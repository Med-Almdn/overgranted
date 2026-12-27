import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Collected, ToolCall } from '../types.js';
import { isMissing, isRecord, type Json, unreadable } from './files.js';

/** Rules can match these, so they are kept at any length. */
const KEEP = new Set([
  'command',
  'file_path',
  'notebook_path',
  'path',
  'pattern',
  'glob',
  'url',
  'query',
  'skill',
  'subagent_type',
]);
const DROP = new Set(['content', 'old_string', 'new_string', 'new_source', 'prompt']);
const SHORT = 1000;

function slim(input: unknown): Json {
  const kept: Json = {};
  if (!isRecord(input)) return kept;
  for (const [key, value] of Object.entries(input)) {
    if (KEEP.has(key)) kept[key] = value;
    else if (DROP.has(key)) continue;
    else if (typeof value === 'string' ? value.length <= SHORT : typeof value !== 'object') {
      kept[key] = value;
    }
  }
  return kept;
}

/** Also matches transcripts that Claude Code set aside as .jsonl.superseded-<time>. */
const TRANSCRIPT = /\.jsonl(\.superseded-[^.]+)?$/;
const MAX_LINE = 256 * 1024 * 1024;

/** One transcript, kept until every session's first folder is known. */
interface Session {
  file: string;
  start?: string;
  id?: string;
  calls: ToolCall[];
}

async function findFiles(folder: string, problem: (text?: string) => void): Promise<string[]> {
  const files: string[] = [];
  const pending = [folder];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    try {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) pending.push(path);
        else if (entry.isSymbolicLink()) problem(`${path}: is a link and was not followed`);
        else if (entry.isFile() && TRANSCRIPT.test(entry.name)) files.push(path);
      }
    } catch (error) {
      if (!isMissing(error)) problem(unreadable(dir, error));
      else if (dir !== folder) problem();
    }
  }
  return files.sort();
}

/**
 * Splits on \n only: node:readline also splits on U+2028, which is legal inside JSON.
 * Yields undefined for a line above the limit.
 */
async function* readLines(file: string, maxLine: number): AsyncGenerator<string | undefined> {
  let rest: Buffer[] = [];
  let size = 0;
  const add = (part: Buffer) => {
    size += part.length;
    if (size > maxLine) rest = [];
    else rest.push(part);
  };
  const take = () => {
    const line = size > maxLine ? undefined : Buffer.concat(rest).toString();
    rest = [];
    size = 0;
    return line;
  };
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
    const data = chunk as Buffer;
    let start = 0;
    for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, start)) {
      add(data.subarray(start, end));
      yield take();
      start = end + 1;
    }
    add(data.subarray(start));
  }
  if (size) yield take();
}

function isoDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Reads the entry's own "type" from a damaged line, ignoring nested ones.
 * Returns undefined when it is not visible.
 */
function ownType(line: string): string | undefined {
  let depth = 0;
  let key: string | undefined;
  let last: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      const start = i + 1;
      for (i = start; i < line.length && line[i] !== '"'; i++) if (line[i] === '\\') i++;
      if (i >= line.length) return undefined;
      last = line.slice(start, i);
      if (depth === 1 && key === 'type') return last;
    } else if (char === ':') key = last;
    else if (char === ',') key = undefined;
    else if (char === '{' || char === '[') {
      depth++;
      key = undefined;
    } else if (char === '}' || char === ']') depth--;
  }
  return undefined;
}

/** A damaged line may have held a tool call unless it clearly was something else. */
function mayHoldCall(line: string): boolean {
  const type = ownType(line);
  return !type || type === 'assistant' || type === 'progress' || line.includes('"tool_use"');
}

/** Content of an assistant message, direct or inside a progress line (older subagent calls). */
function assistantContent(entry: Json): unknown[] {
  const nested = entry.type === 'progress' && isRecord(entry.data) ? entry.data.message : entry;
  if (!isRecord(nested) || nested.type !== 'assistant' || !isRecord(nested.message)) return [];
  return Array.isArray(nested.message.content) ? nested.message.content : [];
}

/** Subagents belong to the session whose folder holds them or, in older versions, by its id. */
function setSessionStarts(sessions: Session[]): void {
  const starts = new Map<string, string>();
  for (const { file, start } of sessions) {
    if (start && file.endsWith('.jsonl')) starts.set(file.slice(0, -'.jsonl'.length), start);
  }
  for (const { file, start, id, calls } of sessions) {
    let parent: string | undefined;
    for (let dir = dirname(file); !parent && dir !== dirname(dir); dir = dirname(dir)) {
      parent = starts.get(dir);
    }
    if (!parent && id && basename(file).startsWith('agent-')) {
      parent = starts.get(join(dirname(file), id));
    }
    const first = parent ?? start;
    if (first) for (const call of calls) call.sessionStart = first;
  }
}

/** Claude Code's own words when a rule or the user stopped a call. */
const REFUSED = /^(?:Permission to use|The user doesn't want|Claude requested permissions)/;

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  const first: unknown = Array.isArray(content) ? content[0] : undefined;
  return isRecord(first) && typeof first.text === 'string' ? first.text : '';
}

/** Marks calls that opened nothing. Any failed Read counts, but a failed command may have run. */
function markRefused(entry: Json, calls: Map<string, ToolCall>): void {
  if (entry.type !== 'user' || !isRecord(entry.message)) return;
  const { content } = entry.message;
  for (const block of Array.isArray(content) ? content : []) {
    if (!isRecord(block) || block.type !== 'tool_result' || block.is_error !== true) continue;
    const call = calls.get(String(block.tool_use_id));
    if (!call) continue;
    if (call.tool === 'Read' || REFUSED.test(textOf(block.content).replace(/^<[^>]*>/, ''))) {
      call.refused = true;
    }
  }
}

export async function readHistory(
  folder: string,
  warnings: string[],
  maxLine = MAX_LINE,
): Promise<Pick<Collected, 'calls' | 'history'> & { bypassSessions: string[] }> {
  const history: Collected['history'] = { files: 0, skippedLines: 0 };
  const problem = (text?: string) => {
    history.incomplete = true;
    if (text) warnings.push(`${text}, so history is incomplete`);
  };
  const sessions: Session[] = [];
  const seen = new Set<string>();
  const bypass = new Map<string, string>();

  for (const file of await findFiles(folder, problem)) {
    const session: Session = { file, calls: [] };
    sessions.push(session);
    let lost = 0;
    const open = new Map<string, ToolCall>();
    try {
      // Stand-ins for lines that lack a date or folder, so the call is not lost.
      let at = (await stat(file)).mtime.toISOString();
      let project = '';
      for await (const line of readLines(file, maxLine)) {
        if (line === undefined) {
          history.skippedLines++;
          lost++;
          continue;
        }
        if (!line.trim()) continue;
        let entry: unknown;
        try {
          entry = JSON.parse(line);
        } catch {
          history.skippedLines++;
          if (mayHoldCall(line)) lost++;
          continue;
        }
        if (!isRecord(entry)) continue;
        const date = isoDate(entry.timestamp);
        if (date) at = date;
        if (typeof entry.cwd === 'string' && entry.cwd) {
          project = entry.cwd;
          session.start ??= project;
        }
        if (typeof entry.sessionId === 'string') session.id ??= entry.sessionId;
        if (entry.permissionMode === 'bypassPermissions') bypass.set(session.id ?? file, at);
        markRefused(entry, open);
        for (const block of assistantContent(entry)) {
          if (!isRecord(block) || block.type !== 'tool_use') continue;
          if (typeof block.name !== 'string' || !block.name) continue;
          if (typeof block.id === 'string' && block.id) {
            if (seen.has(block.id)) continue;
            seen.add(block.id);
          }
          const call: ToolCall = { tool: block.name, input: slim(block.input), at, project };
          session.calls.push(call);
          if (typeof block.id === 'string') open.set(block.id, call);
          if (!date) continue;
          if (!history.from || date < history.from) history.from = date;
          if (!history.to || date > history.to) history.to = date;
        }
      }
      history.files++;
    } catch (error) {
      problem(unreadable(file, error));
    }
    if (lost)
      problem(
        `${file}: ${lost} damaged or oversized ${lost === 1 ? 'line was' : 'lines were'} skipped`,
      );
  }
  setSessionStarts(sessions);
  return {
    calls: sessions.flatMap((session) => session.calls),
    history,
    bypassSessions: [...bypass.values()].sort(),
  };
}
