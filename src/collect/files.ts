import { readFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

export type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Comparison key: on Windows, case and slash direction do not matter. */
export function pathKey(path: string): string {
  const full = resolve(path);
  return process.platform === 'win32' ? full.replaceAll('/', '\\').toLowerCase() : full;
}

/** Like pathKey, but also sees through links when the path exists. */
export async function realKey(path: string): Promise<string> {
  try {
    return pathKey(await realpath(path));
  } catch {
    return pathKey(path);
  }
}

const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

export function isMissing(error: unknown): boolean {
  return code(error) === 'ENOENT' || code(error) === 'ENOTDIR';
}

/** Uses the error code only: messages can quote file contents. */
export function unreadable(file: string, error: unknown): string {
  return `${file}: could not be read (${code(error) ?? 'unknown error'})`;
}

/** Returns undefined when the file is missing, blank or broken. Only broken files warn. */
export async function readJson(file: string, warnings: string[]): Promise<Json | undefined> {
  let text: string;
  try {
    text = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '');
  } catch (error) {
    if (!isMissing(error)) warnings.push(unreadable(file, error));
    return undefined;
  }
  if (!text.trim()) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    warnings.push(`${file}: not valid JSON, so it was skipped`);
    return undefined;
  }
  if (isRecord(value)) return value;
  warnings.push(`${file}: expected a JSON object, so it was skipped`);
  return undefined;
}
