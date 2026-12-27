import { lstat, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { realKey } from './files.js';

export async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** True for the operating system's home folder, unless it is the home being inspected. */
export async function isForeignHome(folder: string, home: string): Promise<boolean> {
  const system = await realKey(homedir());
  return system === (await realKey(folder)) && system !== (await realKey(home));
}

/** Finds the nearest folder, from `start` up, that passes `test`. Stops before any home folder. */
async function findUp(
  start: string,
  home: string,
  test: (folder: string) => Promise<boolean>,
): Promise<string | undefined> {
  const homes = new Set([await realKey(home), await realKey(homedir())]);
  for (let folder = start; !homes.has(await realKey(folder)); folder = dirname(folder)) {
    if (await test(folder)) return folder;
    if (dirname(folder) === folder) break;
  }
  return undefined;
}

/** The project a folder belongs to, or the folder itself when there is none. */
export async function findProject(start: string, home: string): Promise<string> {
  const markers = [
    join('.claude', 'settings.json'),
    join('.claude', 'settings.local.json'),
    '.git',
  ];
  const found = await findUp(start, home, async (folder) => {
    for (const marker of markers) if (await exists(join(folder, marker))) return true;
    return false;
  });
  return found ?? start;
}

/** For a git worktree, returns the main checkout. */
async function mainCheckout(root: string): Promise<string> {
  try {
    const link = /^gitdir: (.+)$/m.exec(await readFile(join(root, '.git'), 'utf8'))?.[1];
    if (!link) return root;
    const gitDir = resolve(root, link.trim());
    const common = resolve(gitDir, (await readFile(join(gitDir, 'commondir'), 'utf8')).trim());
    return common.endsWith('.git') ? dirname(common) : root;
  } catch {
    // .git is a folder, or a submodule link without commondir.
    return root;
  }
}

async function isOwn(path: string): Promise<boolean> {
  const uid = process.getuid?.();
  if (uid === undefined) return true;
  try {
    return (await lstat(path)).uid === uid;
  } catch {
    return true;
  }
}

/**
 * Folders whose .claude/settings.local.json applies in `folder`, lowest precedence first.
 * Outside Windows, Claude Code keeps that file at the git root:
 * https://code.claude.com/docs/en/settings#where-claude-code-looks-for-each-file
 */
export async function localFolders(
  folder: string,
  home: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  if (platform === 'win32') return [folder];
  const gitRoot = await findUp(folder, home, (dir) => exists(join(dir, '.git')));
  if (!gitRoot) return [folder];
  const root = await mainCheckout(gitRoot);
  const homes = [await realKey(home), await realKey(homedir())];
  if (root === folder || homes.includes(await realKey(root))) return [folder];
  for (const path of [root, join(root, '.git'), join(root, '.claude')]) {
    if (!(await isOwn(path))) return [folder];
  }
  return [folder, root];
}
