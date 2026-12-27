import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assess } from './assess/index.js';
import { redact } from './assess/redact.js';
import { collect } from './collect/index.js';
import { applyFix, describePlan, planFix, planUndo, undo } from './fix/index.js';
import { match } from './match/index.js';
import { render } from './report/index.js';
import { stripControl } from './shared/sanitize.js';

export interface Io {
  home: string;
  cwd: string;
  managedFile?: string;
  /** CLAUDE_CONFIG_DIR is set, which this version cannot follow. */
  customConfigDir?: boolean;
  out(text: string): void;
  err(text: string): void;
  /** Undefined when no person is there to answer. */
  ask?: (question: string) => Promise<string>;
}

export const HELP = `overgranted: see what your AI agent can do, what it actually did, and what to lock down.

Usage
  overgranted                 Show the report. Changes nothing.
  overgranted --html [file]   Save the report as a web page.
  overgranted --json          Print the report as JSON.
  overgranted fix             Preview safer settings, then choose which to apply.
  overgranted undo            Show what the last fix changed, then ask before restoring it.

Options
  --all       Include every project found in your history.
  --servers   List every MCP server. Without it, the report shows the first 20.
  --force     With undo: restore files even if they changed since the fix.
  --help      Show this help.
  --version   Show the version.

It works offline. It reads Claude Code settings, session history and the names of
your MCP servers.`;

/** The generated page carries this tag near its start. */
const REPORT_MARK = '<meta name="generator" content="overgranted">';
const DEFAULT_REPORT = 'overgranted-report.html';

const show = (text: string) => redact(stripControl(text));

class UsageError extends Error {}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        all: { type: 'boolean' },
        force: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        html: { type: 'boolean' },
        json: { type: 'boolean' },
        servers: { type: 'boolean' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

async function version(): Promise<string> {
  const text = await readFile(new URL('../package.json', import.meta.url), 'utf8');
  return (JSON.parse(text) as { version: string }).version;
}

/** Replaces an earlier report, but never some other file. */
async function saveReport(file: string, html: string): Promise<void> {
  const link = await lstat(file).catch(() => undefined);
  if (link && !link.isFile()) throw new Error(`${file} is not a normal file. Choose another name.`);
  const existing = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (existing !== undefined && !existing.slice(0, 4000).includes(REPORT_MARK)) {
    throw new Error(
      `${file} already exists and is not an overgranted report. Choose another name.`,
    );
  }
  await writeFile(file, html, { mode: 0o600 });
}

/**
 * Reads "all", or numbers such as "1,3" and "2-4". Returns positions from 0,
 * an empty list for no, or undefined when any part is not clear.
 */
export function parseChoice(answer: string, total: number): number[] | undefined {
  const text = answer.trim().toLowerCase();
  if (/^(?:|n|no|none)$/.test(text)) return [];
  if (text === 'all') return Array.from({ length: total }, (_, index) => index);
  const chosen = new Set<number>();
  for (const part of text.replace(/\s*-\s*/g, '-').split(/[\s,]+/)) {
    if (part === '') continue;
    const range = /^(\d{1,6})(?:-(\d{1,6}))?$/.exec(part);
    if (!range) return undefined;
    const from = Number(range[1]);
    const to = Number(range[2] ?? from);
    if (from < 1 || to > total || from > to) return undefined;
    for (let number = from; number <= to; number++) chosen.add(number - 1);
  }
  return chosen.size > 0 ? [...chosen].sort((a, b) => a - b) : undefined;
}

const MAX_TRIES = 3;

async function choose(ask: NonNullable<Io['ask']>, io: Io, total: number): Promise<number[]> {
  const example = total > 1 ? 'numbers like 1,2, or all' : '1 or all';
  for (let tries = 0; tries < MAX_TRIES; tries++) {
    const answer = await ask(`Which changes do you want? Type ${example}. Press Enter for none: `);
    const chosen = parseChoice(answer, total);
    if (chosen) return chosen;
    io.err(`Type numbers from 1 to ${total}, all, or press Enter for none.`);
  }
  return [];
}

const NO_TERMINAL = 'Nothing was changed. Run this in a terminal so you can answer.';

async function main(argv: string[], io: Io): Promise<number> {
  const { values, positionals } = parse(argv);
  if (values.help) {
    io.out(HELP);
    return 0;
  }
  if (values.version) {
    io.out(await version());
    return 0;
  }
  if (values.html && values.json) throw new UsageError('Use --html or --json, not both.');

  const first = positionals[0];
  if (values.html && (first === 'fix' || first === 'undo')) {
    throw new UsageError(`--html does not work with ${first}.`);
  }
  const command = !values.html && (first === 'fix' || first === 'undo') ? first : 'report';
  const extra = positionals.slice(command === 'report' ? (values.html ? 1 : 0) : 1);
  if (extra.length > 0) throw new UsageError(`Unknown argument: ${extra[0]}`);
  if (command !== 'report' && (values.html || values.json)) {
    throw new UsageError(`--html and --json do not work with ${command}.`);
  }
  if (values.force && command !== 'undo') throw new UsageError('--force only works with undo.');

  if (values.servers && (command !== 'report' || values.html || values.json)) {
    throw new UsageError(
      '--servers only works with the terminal report. The other reports list every server.',
    );
  }

  const backupDir = join(io.home, '.overgranted', 'backups');

  if (command === 'undo') {
    const options = { backupDir, force: values.force };
    const plan = await planUndo(options);
    io.out(plan.text);
    if (!plan.canRestore) return 0;
    if (!io.ask) {
      io.err(NO_TERMINAL);
      return 1;
    }
    if (!/^y(?:es)?$/i.test((await io.ask('Restore these files? [y/N] ')).trim())) {
      io.out('Nothing was changed.');
      return 0;
    }
    const result = await undo({ ...options, id: plan.id });
    for (const file of result.restored) io.out(`Restored ${show(file)}`);
    if (result.restored.length + result.changedSince.length === 0) {
      io.out('Nothing to restore. Your settings already match the backup.');
    }
    for (const file of result.changedSince) {
      io.err(`Not restored, because it changed after the fix: ${show(file)}`);
    }
    if (result.changedSince.length > 0) {
      io.err('Run "npx overgranted undo --force" to restore anyway and lose those later changes.');
      return 1;
    }
    return 0;
  }

  if (io.customConfigDir) {
    throw new Error(
      'CLAUDE_CONFIG_DIR is set, and this version only reads the default .claude folder. Unset it to check that folder.',
    );
  }

  const collected = await collect({
    home: io.home,
    cwd: io.cwd,
    all: values.all,
    managedFile: io.managedFile,
  });
  const matched = match(collected);
  const assessment = assess(collected, matched);

  if (command === 'report') {
    if (values.html) {
      const file = resolve(io.cwd, first ?? DEFAULT_REPORT);
      await saveReport(file, render(collected, matched, assessment, 'html'));
      io.out(`Report saved to ${show(file)}`);
    } else {
      const format = values.json ? 'json' : 'terminal';
      io.out(render(collected, matched, assessment, format, { allServers: values.servers }));
    }
    return 0;
  }

  const plan = await planFix(collected, assessment);
  io.out(describePlan(plan));
  if (plan.changes.length === 0) return 0;
  if (!io.ask) {
    io.err(NO_TERMINAL);
    return 1;
  }
  io.out('\nNothing has changed yet. A backup is made before any change.');
  const chosen = new Set(await choose(io.ask, io, plan.changes.length));
  if (chosen.size === 0) {
    io.out('Nothing was changed.');
    return 0;
  }
  const changes = plan.changes.filter((_, index) => chosen.has(index));
  const id = await applyFix({ ...plan, changes }, { backupDir });
  const kept = plan.changes.length - changes.length;
  io.out(`Done. ${changes.length} changed, ${kept} left as they were. Backup: ${id}`);
  if (kept > 0) io.out('Rules you kept still work, so Claude may not ask about what they allow.');
  io.out('To go back, run: npx overgranted undo');
  return 0;
}

/** Runs one command and returns the exit code: 0 fine, 1 failed, 2 wrong usage. */
export async function run(argv: string[], io: Io): Promise<number> {
  try {
    return await main(argv, io);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.err(show(message));
    if (error instanceof UsageError) {
      io.err('Run "npx overgranted --help" to see the options.');
      return 2;
    }
    return 1;
  }
}
