import { createHash, randomBytes } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { chmod, chown, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { redact } from '../assess/redact.js';
import { stripControl } from '../shared/sanitize.js';

/** Safe to print: one line, no control characters, no secrets. */
export function show(text: string): string {
  return redact(stripControl(text).replace(/\s+/g, ' '));
}

export const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export const errorCode = (error: unknown): string =>
  (error as NodeJS.ErrnoException | undefined)?.code ?? 'unknown error';

export function reasonOf(error: unknown): string {
  if (error instanceof DamagedError) return 'writing failed partway';
  switch (errorCode(error)) {
    case 'ENOENT':
      return 'it no longer exists';
    case 'EACCES':
    case 'EPERM':
    case 'EROFS':
      return 'permission was denied';
    case 'ENOSPC':
      return 'the disk is full';
    case 'EBUSY':
      return 'another program is using it';
    default:
      return `the system reported ${errorCode(error)}`;
  }
}

/** UNC and device paths, such as \\\\server\\share or //server/share. */
export const isNetworkPath = (file: string): boolean => /^[\\/]{2}/.test(file);

/** The only files this tool may ever change: .claude/settings.json and settings.local.json. */
export function isSettingsPath(file: string): boolean {
  return (
    isAbsolute(file) &&
    !file.includes('\0') &&
    !isNetworkPath(file) &&
    /^settings(\.local)?\.json$/i.test(basename(file)) &&
    basename(dirname(file)).toLowerCase() === '.claude'
  );
}

export async function readSettings(file: string): Promise<{ real: string; bytes: Buffer }> {
  const real = await realpath(file);
  if (!(await stat(real)).isFile()) throw Object.assign(new Error(), { code: 'EISDIR' });
  return { real, bytes: await readFile(real) };
}

export class ChangedError extends Error {}

/** A failed write could not be put back, so the file may be incomplete. */
export class DamagedError extends Error {}

/** Writes only if the file still has the expected hash (null: is missing). */
export async function replaceFile(
  real: string,
  bytes: Buffer,
  expected: string | null,
): Promise<void> {
  // On Windows a new file would lose the custom permissions of the old one.
  if (process.platform === 'win32' && expected !== null) {
    await writeInPlace(real, bytes, expected);
  } else await swapFile(real, bytes, expected);
}

/** Windows refuses for a moment while an editor or virus scanner has the file open. */
async function retryBusy<T>(action: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      const busy = ['EPERM', 'EACCES', 'EBUSY'].includes(errorCode(error));
      if (process.platform !== 'win32' || !busy || attempt > 5) throw error;
      await sleep(30 * attempt);
    }
  }
}

async function readAll(handle: FileHandle): Promise<Buffer> {
  const bytes = Buffer.alloc((await handle.stat()).size);
  let done = 0;
  while (done < bytes.length) {
    const { bytesRead } = await handle.read(bytes, done, bytes.length - done, done);
    if (!bytesRead) break;
    done += bytesRead;
  }
  return bytes.subarray(0, done);
}

async function writeAt(handle: FileHandle, bytes: Buffer, start: number): Promise<void> {
  let done = 0;
  while (done < bytes.length) {
    done += (await handle.write(bytes, done, bytes.length - done, start + done)).bytesWritten;
  }
}

/**
 * Other programs may read the file meanwhile. Line breaks at the end keep it valid JSON, so
 * they fill any size difference and the content itself goes out in one write of equal size.
 */
async function writeAll(handle: FileHandle, bytes: Buffer, oldSize: number): Promise<void> {
  const difference = Buffer.alloc(Math.abs(bytes.length - oldSize), '\n');
  if (bytes.length >= oldSize) {
    await writeAt(handle, difference, oldSize);
    await writeAt(handle, bytes, 0);
  } else {
    await writeAt(handle, Buffer.concat([bytes, difference]), 0);
    await handle.truncate(bytes.length);
  }
  await handle.sync();
  if (!(await readAll(handle)).equals(bytes)) throw new Error('the written content differs');
}

/** Keeps the existing file and its permissions. The caller must hold a backup. */
export async function writeInPlace(real: string, bytes: Buffer, expected: string): Promise<void> {
  const handle = await retryBusy(() => open(real, 'r+')).catch((error) => {
    throw errorCode(error) === 'ENOENT' ? new ChangedError() : error;
  });
  try {
    const old = await readAll(handle);
    if (sha256(old) !== expected) throw new ChangedError();
    try {
      await writeAll(handle, bytes, old.length);
    } catch (error) {
      try {
        await writeAll(handle, old, (await handle.stat()).size);
      } catch {
        throw new DamagedError();
      }
      throw error;
    }
  } finally {
    await handle.close();
  }
}

/** Swaps the file in one step, so a crash cannot leave half a file. */
export async function swapFile(
  real: string,
  bytes: Buffer,
  expected: string | null,
): Promise<void> {
  const temp = join(dirname(real), `.overgranted-${randomBytes(8).toString('hex')}.tmp`);
  try {
    const info = expected === null ? undefined : await stat(real);
    const handle = await open(temp, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (info) {
      const made = await stat(temp);
      if (made.uid !== info.uid || made.gid !== info.gid) {
        await chown(temp, info.uid, info.gid).catch(() => {});
      }
      await chmod(temp, info.mode & 0o777);
    }
    await retryBusy(async () => {
      const now = await readFile(real).then(sha256, (error) => {
        if (errorCode(error) === 'ENOENT') return null;
        throw error;
      });
      if (now !== expected) throw new ChangedError();
      await rename(temp, real);
    });
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}
