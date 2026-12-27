import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { vi } from 'vitest';
import type { JsonReport } from '../../src/report/index.js';
import { type Io, run } from '../../src/run.js';
import { callLine, createFakeHome } from '../fixtures/home.js';

/** The clock of every test here. */
export const NOW = Date.parse('2027-03-01T12:00:00.000Z');
export const ago = (days: number, minutes = 0) =>
  new Date(NOW - days * 86_400_000 - minutes * 60_000).toISOString();

/** File contents. Strings are written as they are, objects as JSON. */
export interface Files {
  user?: unknown;
  project?: unknown;
  local?: unknown;
  managed?: unknown;
  /** ~/.claude.json */
  home?: unknown;
  /** .mcp.json in the project */
  mcp?: unknown;
  /** Lines of one session file. */
  history?: string[];
}

export const allow = (...rules: string[]) => ({ permissions: { allow: rules } });

/** A temporary home and project that hold only the given files. */
export async function createWorld(files: Files = {}) {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.stubEnv('NO_COLOR', '1');
  const fake = await createFakeHome();
  const paths: Record<keyof Files, string> = {
    user: join(fake.home, '.claude', 'settings.json'),
    project: join(fake.project, '.claude', 'settings.json'),
    local: join(fake.project, '.claude', 'settings.local.json'),
    managed: fake.managedFile,
    home: join(fake.home, '.claude.json'),
    mcp: join(fake.project, '.mcp.json'),
    history: join(fake.home, '.claude', 'projects', 'made-up-shop', 'session.jsonl'),
  };
  await mkdir(join(fake.project, '.git'), { recursive: true });

  const write = async (next: Files) => {
    for (const [name, path] of Object.entries(paths) as [keyof Files, string][]) {
      const value = next[name];
      await rm(path, { force: true });
      if (value === undefined) continue;
      await mkdir(dirname(path), { recursive: true });
      const text = Array.isArray(value) ? `${value.join('\n')}\n` : JSON.stringify(value, null, 2);
      await writeFile(path, typeof value === 'string' ? value : text);
    }
  };
  await write(files);

  /** Runs one command. Without answers, no person is there to ask. */
  const go = async (args: string[], answers?: string[], extra: Partial<Io> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const progress: string[] = [];
    const questions: string[] = [];
    const left = [...(answers ?? [])];
    const code = await run(args, {
      home: fake.home,
      cwd: fake.project,
      managedFile: fake.managedFile,
      out: (text) => out.push(text),
      err: (text) => err.push(text),
      progress: (text) => progress.push(text),
      ask: answers
        ? async (question) => {
            questions.push(question);
            return left.shift() ?? '';
          }
        : undefined,
      ...extra,
    });
    return { code, out: out.join('\n'), err: err.join('\n'), progress, questions };
  };

  /** The same report in both formats. */
  const reports = async (...args: string[]) => {
    const terminal = await go(args);
    const json = await go(['--json', ...args]);
    const codes = [terminal.code, json.code];
    if (codes.some((code) => code !== 0)) throw new Error(`Exit codes ${codes}: ${terminal.err}`);
    return {
      terminal: terminal.out,
      json: JSON.parse(json.out) as JsonReport,
      jsonText: json.out,
    };
  };
  return { ...fake, paths, write, go, reports };
}

export type World = Awaited<ReturnType<typeof createWorld>>;
export type Reports = Awaited<ReturnType<World['reports']>>;

/** Harmless searches, spread evenly from `days` ago until yesterday. */
export function searches(cwd: string, count: number, days: number): string[] {
  return Array.from({ length: count }, (_, i) =>
    callLine('Glob', { pattern: `**/*.${i}` }, ago(1 + ((days - 1) * i) / (count - 1 || 1)), cwd),
  );
}

/** Small seeded generator (mulberry32), so every run sees the same cases. */
export function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const chance = (share: number) => next() < share;
  const int = (max: number) => Math.floor(next() * max);
  return {
    chance,
    int,
    pick: <T>(list: readonly T[]): T => list[int(list.length)] as T,
    some: <T>(list: readonly T[], share: number): T[] => list.filter(() => chance(share)),
  };
}
export type Random = ReturnType<typeof random>;
