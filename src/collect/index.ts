import { isAbsolute, join, resolve } from 'node:path';
import { stripControl } from '../shared/sanitize.js';
import type { Collected, CollectOptions, McpServer } from '../types.js';
import { pathKey, realKey } from './files.js';
import { readHistory } from './history.js';
import { exists, findProject, isForeignHome, localFolders } from './project.js';
import { homeServers, projectServers } from './servers.js';
import {
  managedPath,
  readManaged,
  readSettings,
  resolveMode,
  rulesOf,
  type SettingsFile,
} from './settings.js';

/** Folders come from untrusted history. Opening a network path would contact another machine. */
function isLocalFolder(path: string): boolean {
  return isAbsolute(path) && !/^[\\/]{2}/.test(path);
}

export async function collect(options: CollectOptions): Promise<Collected> {
  const warnings: string[] = [];
  /** Warnings that mean some rules could be missing. */
  const problems: string[] = [];
  const home = resolve(options.home);
  const cwd = resolve(options.cwd);
  const { calls, history, bypassSessions } = await readHistory(
    join(home, '.claude', 'projects'),
    warnings,
  );

  const projects = new Map([[pathKey(cwd), cwd]]);
  if (options.all) {
    for (const path of [
      ...new Set(calls.flatMap((c) => [c.sessionStart ?? c.project, c.project])),
    ].sort()) {
      if (!isLocalFolder(path)) continue;
      const key = pathKey(path);
      if (!projects.has(key) && (await exists(path))) projects.set(key, resolve(path));
    }
  }

  const userFile = join(home, '.claude', 'settings.json');
  const user = await readSettings(userFile, 'user', problems);
  const managedFile = resolve(options.managedFile ?? managedPath());
  const managed = await readManaged(managedFile, problems);

  const read = new Set([await realKey(userFile)]);
  const isNew = async (file: string) => {
    const key = await realKey(file);
    return !read.has(key) && Boolean(read.add(key));
  };
  const project: SettingsFile[] = [];
  const servers: McpServer[] = [];
  const serverKeys = new Set<string>();
  let current: SettingsFile[] = [];
  for (const folder of projects.values()) {
    if (await isForeignHome(folder, home)) {
      warnings.push(`${folder}: skipped, because it is another home folder`);
      continue;
    }
    // The shared file has no parent fallback in Claude Code. The local file can have one.
    const files: [string, 'project' | 'local'][] = [
      [join(folder, '.claude', 'settings.json'), 'project'],
    ];
    for (const place of await localFolders(folder, home)) {
      files.push([join(place, '.claude', 'settings.local.json'), 'local']);
    }
    const layers: SettingsFile[] = [];
    for (const [file, scope] of files) {
      if (await isNew(file)) layers.push(...(await readSettings(file, scope, problems)));
    }
    if (folder === cwd) current = layers;
    project.push(...layers);

    const parent = await findProject(folder, home);
    for (const place of new Set([folder, parent])) {
      serverKeys.add(pathKey(place));
      const file = join(place, '.mcp.json');
      if (await isNew(file)) servers.push(...(await projectServers(file, warnings)));
    }
    if (folder !== cwd || parent === cwd) continue;
    const unused: string[] = [];
    for (const name of ['settings.json', 'settings.local.json']) {
      const file = join(parent, '.claude', name);
      if (!read.has(await realKey(file)) && (await exists(file))) unused.push(name);
    }
    // The report looks for this exact beginning.
    warnings.push(
      unused.length
        ? `Run this in the project's main folder: ${parent}. Its ${unused.join(' and ')} ${unused.length === 1 ? 'does' : 'do'} not apply here`
        : `${parent}: used as the project folder`,
    );
  }
  const homeFile = join(home, '.claude.json');
  servers.unshift(...(await homeServers(homeFile, serverKeys, warnings)));

  const rules = [...user, ...project, ...managed].flatMap((file) =>
    rulesOf(file, warnings, problems),
  );
  const defaultMode = resolveMode([...user, ...current, ...managed], warnings);
  if (managed.some((file) => file.data.allowManagedPermissionRulesOnly === true)) {
    warnings.push(
      `${managedFile}: allowManagedPermissionRulesOnly is on, so rules from other files may have no effect`,
    );
  }

  return {
    rules,
    calls,
    servers,
    ...(defaultMode !== undefined && { defaultMode }),
    history,
    ...(bypassSessions.length > 0 && { bypassSessions }),
    ...(problems.length > 0 && { settingsIncomplete: true }),
    warnings: [...problems, ...warnings].map(stripControl),
  };
}
