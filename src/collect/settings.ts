import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Decision, Rule, Scope } from '../types.js';
import { isMissing, isRecord, type Json, pathKey, readJson, unreadable } from './files.js';

export interface SettingsFile {
  file: string;
  scope: Scope;
  permissions: Json;
  data: Json;
}

const DECISIONS: Decision[] = ['allow', 'ask', 'deny'];
const MODES = new Set([
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'dontAsk',
  'bypassPermissions',
  'manual',
]);

/** Paths from https://code.claude.com/docs/en/managed-settings */
export function managedPath(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode\\managed-settings.json';
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode/managed-settings.json';
  return '/etc/claude-code/managed-settings.json';
}

export async function readSettings(
  file: string,
  scope: Scope,
  warnings: string[],
): Promise<SettingsFile[]> {
  const data = await readJson(file, warnings);
  if (!data) return [];
  let permissions = data.permissions;
  if (permissions !== undefined && !isRecord(permissions)) {
    warnings.push(`${file}: "permissions" should be an object, so it was skipped`);
  }
  if (!isRecord(permissions)) permissions = {};
  return [{ file, scope, permissions: permissions as Json, data }];
}

/** Reads the managed file, then its managed-settings.d drop-ins in alphabetical order. */
export async function readManaged(file: string, warnings: string[]): Promise<SettingsFile[]> {
  const found = await readSettings(file, 'managed', warnings);
  const folder = join(dirname(file), 'managed-settings.d');
  let names: string[] = [];
  try {
    names = await readdir(folder);
  } catch (error) {
    if (!isMissing(error)) warnings.push(unreadable(folder, error));
  }
  for (const name of names.sort()) {
    if (name.startsWith('.') || !name.endsWith('.json')) continue;
    found.push(...(await readSettings(join(folder, name), 'managed', warnings)));
  }
  return found;
}

/** Ids use the position, not the text, because the text may hold a secret. */
export function rulesOf(settings: SettingsFile, warnings: string[], problems: string[]): Rule[] {
  const { file, scope, permissions } = settings;
  const fileId = createHash('sha256').update(pathKey(file)).digest('hex').slice(0, 12);
  const rules: Rule[] = [];
  for (const decision of DECISIONS) {
    const list = permissions[decision];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      problems.push(`${file}: "permissions.${decision}" should be a list, so it was skipped`);
      continue;
    }
    let invalid = 0;
    list.forEach((raw: unknown, index) => {
      if (typeof raw === 'string' && raw.trim()) {
        rules.push({ id: `${scope}-${fileId}-${decision}-${index}`, raw, decision, scope, file });
      } else invalid++;
    });
    if (invalid) {
      warnings.push(
        `${file}: "permissions.${decision}" has ${invalid} entries that are not rules, skipped`,
      );
    }
  }
  return rules;
}

/**
 * Resolves permissions.defaultMode. `layers` goes from lowest to highest precedence.
 * Project and local files cannot turn on auto or bypassPermissions.
 */
export function resolveMode(layers: SettingsFile[], warnings: string[]): string | undefined {
  const disabled = (key: string) =>
    layers.some((l) => l.permissions[key] === 'disable' || l.data[key] === 'disable');
  let mode: string | undefined;
  for (const { file, scope, permissions } of layers) {
    const value = permissions.defaultMode;
    if (value === undefined) continue;
    if (typeof value !== 'string' || !MODES.has(value)) {
      warnings.push(`${file}: "permissions.defaultMode" is not a known mode, so it was ignored`);
    } else if (
      (value === 'auto' || value === 'bypassPermissions') &&
      (scope === 'project' || scope === 'local')
    ) {
      warnings.push(
        `${file}: defaultMode "${value}" has no effect in a ${scope} file (Claude Code before 2.1.257 did honor bypassPermissions here)`,
      );
    } else mode = value === 'manual' ? 'default' : value;
  }
  if (mode === 'bypassPermissions' && disabled('disableBypassPermissionsMode')) return 'default';
  if (mode === 'auto' && disabled('disableAutoMode')) return 'default';
  return mode;
}
