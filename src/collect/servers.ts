import type { McpServer, Scope } from '../types.js';
import { isRecord, pathKey, readJson } from './files.js';

function names(
  value: unknown,
  scope: Scope,
  file: string,
  label: string,
  warnings: string[],
): McpServer[] {
  if (value === undefined) return [];
  if (!isRecord(value)) {
    warnings.push(`${file}: ${label} should be an object, so it was skipped`);
    return [];
  }
  return Object.keys(value).map((name) => ({ name, scope, file }));
}

export async function projectServers(file: string, warnings: string[]): Promise<McpServer[]> {
  const data = await readJson(file, warnings);
  return names(data?.mcpServers, 'project', file, '"mcpServers"', warnings);
}

/** Reads user servers, plus local servers of the projects in `projectKeys`. */
export async function homeServers(
  file: string,
  projectKeys: Set<string>,
  warnings: string[],
): Promise<McpServer[]> {
  const data = await readJson(file, warnings);
  if (!data) return [];
  const found = names(data.mcpServers, 'user', file, '"mcpServers"', warnings);
  if (data.projects === undefined) return found;
  if (!isRecord(data.projects)) {
    warnings.push(`${file}: "projects" should be an object, so it was skipped`);
    return found;
  }
  const local = new Map<string, McpServer>();
  for (const [path, entry] of Object.entries(data.projects)) {
    if (!projectKeys.has(pathKey(path))) continue;
    if (!isRecord(entry)) {
      warnings.push(`${file}: a "projects" entry should be an object, so it was skipped`);
      continue;
    }
    const label = '"mcpServers" of a project';
    for (const s of names(entry.mcpServers, 'local', file, label, warnings)) local.set(s.name, s);
  }
  return [...found, ...local.values()];
}
