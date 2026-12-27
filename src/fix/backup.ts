import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { errorCode, isNetworkPath, isSettingsPath, reasonOf, sha256 } from './files.js';

export interface BackupEntry {
  /** Path as listed in the plan. May be a symbolic link. */
  file: string;
  /** Real file behind it. */
  real: string;
  before: string;
  after: string;
}

const ID = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/;
const HASH = /^[0-9a-f]{64}$/;
const idFor = (time: number) => new Date(time).toISOString().replace(/[:.]/g, '-');
const timeOf = (id: string) =>
  Date.parse(id.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, 'T$1:$2:$3.$4Z'));

async function listIds(backupDir: string): Promise<string[]> {
  try {
    return (await readdir(backupDir)).filter((name) => ID.test(name)).sort();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw new Error(`Cannot read the backup folder: ${reasonOf(error)}.`);
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/** The manifest is written last, so a folder without one means no settings were changed. */
export async function createBackup(
  backupDir: string,
  files: (BackupEntry & { bytes: Buffer })[],
): Promise<string> {
  const private600 = { flag: 'wx', mode: 0o600, flush: true } as const;
  try {
    await mkdir(backupDir, { recursive: true, mode: 0o700 });
    // Ids always increase, even if the clock went back.
    const newest = (await listIds(backupDir)).at(-1);
    let time = Math.max(Date.now(), newest ? timeOf(newest) + 1 || 0 : 0);
    for (; ; time++) {
      try {
        await mkdir(join(backupDir, idFor(time)), { mode: 0o700 });
        break;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
      }
    }
    const id = idFor(time);
    for (const [i, { bytes }] of files.entries()) {
      await writeFile(join(backupDir, id, `${i}.bak`), bytes, private600);
    }
    const entries = files.map(({ file, real, before, after }) => ({ file, real, before, after }));
    await writeFile(
      join(backupDir, id, 'manifest.json'),
      `${JSON.stringify({ version: 1, files: entries }, null, 2)}\n`,
      private600,
    );
    return id;
  } catch (error) {
    throw new Error(`Could not save a backup, so nothing was changed: ${reasonOf(error)}.`);
  }
}

export async function markUndone(backupDir: string, id: string): Promise<void> {
  await writeFile(join(backupDir, id, 'undone'), '', { mode: 0o600 });
}

/** Fails unless the backup exists and is not undone yet. */
export async function checkBackup(backupDir: string, id: string): Promise<void> {
  if (!ID.test(id)) throw new Error('That is not a valid backup id.');
  if (!(await exists(join(backupDir, id, 'manifest.json')))) {
    throw new Error(`Backup ${id} was not found.`);
  }
  if (await exists(join(backupDir, id, 'undone'))) {
    throw new Error(`Backup ${id} was already undone.`);
  }
}

/** Backups not yet undone, newest first. */
export async function openBackups(backupDir: string): Promise<string[]> {
  const open: string[] = [];
  for (const id of (await listIds(backupDir)).reverse()) {
    const dir = join(backupDir, id);
    if ((await exists(join(dir, 'manifest.json'))) && !(await exists(join(dir, 'undone')))) {
      open.push(id);
    }
  }
  return open;
}

function isEntry(value: unknown): value is BackupEntry {
  const e = value as Partial<BackupEntry> | null;
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof e.file === 'string' &&
    isSettingsPath(e.file) &&
    typeof e.real === 'string' &&
    isAbsolute(e.real) &&
    !isNetworkPath(e.real) &&
    typeof e.before === 'string' &&
    HASH.test(e.before) &&
    typeof e.after === 'string' &&
    HASH.test(e.after)
  );
}

/** Reads a backup as untrusted input. Fails unless everything in it checks out. */
export async function readBackup(
  backupDir: string,
  id: string,
): Promise<(BackupEntry & { bytes: Buffer })[]> {
  const damaged = new Error(`Backup ${id} is damaged, so nothing was restored.`);
  try {
    const manifest = JSON.parse(await readFile(join(backupDir, id, 'manifest.json'), 'utf8'));
    const files: unknown = manifest?.version === 1 ? manifest.files : undefined;
    if (!Array.isArray(files) || !files.length || !files.every(isEntry)) throw damaged;
    if (new Set(files.map((f) => f.real)).size !== files.length) throw damaged;
    const result = [];
    for (const [i, entry] of files.entries()) {
      const backup = join(backupDir, id, `${i}.bak`);
      if (!(await lstat(backup)).isFile()) throw damaged;
      const bytes = await readFile(backup);
      if (sha256(bytes) !== entry.before) throw damaged;
      result.push({ ...entry, bytes });
    }
    return result;
  } catch {
    throw damaged;
  }
}
