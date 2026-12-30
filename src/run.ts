import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { assess } from './assess/index.js';
import { redact } from './assess/redact.js';
import { collect } from './collect/index.js';
import { applyFix, describePlan, planFix, planUndo, undo } from './fix/index.js';
import { match } from './match/index.js';
import { renderFeedback } from './report/feedback.js';
import { render } from './report/index.js';
import { stripControl } from './shared/sanitize.js';
import type { Assessment } from './types.js';

export interface Io {
  home: string;
  cwd: string;
  managedFile?: string;
  /** CLAUDE_CONFIG_DIR is set, which this version cannot follow. */
  customConfigDir?: boolean;
  out(text: string): void;
  err(text: string): void;
  /** Short status shown while working. Missing when nobody is watching. */
  progress?: (text: string) => void;
  /** Undefined when no person is there to answer. */
  ask?: (question: string) => Promise<string>;
  /** Sends the summary to the author. Undefined when there is no inbox. */
  send?: (text: string) => Promise<boolean>;
}

export const HELP = `overgranted: see what your AI agent can do, what it actually did, and what to lock down.

Usage
  overgranted                 Show the report. Changes nothing.
  overgranted --json          Print the report as JSON.
  overgranted fix             Preview safer settings, then choose which to apply.
  overgranted undo            Show what the last fix changed, then ask before restoring it.
  overgranted feedback        Show a short summary and choose whether to send it to the author.

Options
  --all       Include every project found in your history.
  --problems  Explain every problem: the reason, the rules, where it happened and the fix.
  --servers   List every MCP server and how often it was used.
  --check     Exit with code 3 if a rule problem is medium or high, or settings cannot be read.
  --force     With undo: restore files even if they changed since the fix.
  --help      Show this help.
  --version   Show the version.

Checks run on your computer. They read Claude Code settings, session history and
the names of your MCP servers. A summary goes to the author only if you say yes.`;

const show = (text: string) => redact(stripControl(text));

class UsageError extends Error {}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        all: { type: 'boolean' },
        check: { type: 'boolean' },
        force: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        json: { type: 'boolean' },
        problems: { type: 'boolean' },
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

const CHECK_FAILED = 3;

/** Past reads and sessions do not count: a check in a script is about the current settings. */
function needsWork({ grade, noData, findings }: Assessment): boolean {
  return (
    (grade === '?' && !noData) ||
    findings.some(
      ({ id, severity, ruleIds }) =>
        severity !== 'low' && (ruleIds.length > 0 || id === 'bypass-permissions'),
    )
  );
}

const LINE = '-'.repeat(60);
const FEEDBACK_INTRO = `This summary has your system, grade, counts and problem types. It leaves out your
rules, commands, file names, project names and server names.`;
const SHARE_INTRO = `Help make overgranted better? You can send the author a summary of this result:
your system, grade, counts and problem types. It leaves out your rules, commands,
file names, project names and server names.`;
const COPY_IT = `You can copy the text between the lines and send it to the person who asked you to
try overgranted, or paste it into a public issue:
https://github.com/Med-Almdn/overgranted/issues/new`;

const VPN_HINT =
  'If you use a VPN, it may cover only your browser. Turn on its TUN or global mode and try again.';

const boxed = (text: string) => `\n${LINE}\n${text}\n${LINE}\n`;
const isYes = (answer: string) => /^y(?:es)?$/i.test(answer.trim());

async function deliver(io: Io, send: NonNullable<Io['send']>, summary: string): Promise<boolean> {
  io.progress?.('Sending...');
  const sent = await send(summary);
  io.progress?.('');
  if (sent) io.out('Sent. Thank you!');
  return sent;
}

/** Asks one time only, after the first report that a person sees. */
async function offerToShare(io: Io, summary: string): Promise<void> {
  const { ask, send } = io;
  if (!ask || !send) return;
  const folder = join(io.home, '.overgranted');
  const marker = join(folder, 'asked-to-share');
  if (await stat(marker).catch(() => undefined)) return;

  io.out(`\n${SHARE_INTRO}`);
  let answer = await ask('Send it? [y/N, or s to see it first] ');
  if (/^s(?:ee)?$/i.test(answer.trim())) {
    io.out(boxed(summary));
    answer = await ask('Send it? [y/N] ');
  }
  // Without this file the question comes back next time, which is harmless.
  await mkdir(folder, { recursive: true, mode: 0o700 })
    .then(() => writeFile(marker, 'overgranted asked once whether to share a summary.\n'))
    .catch(() => undefined);
  if (!isYes(answer)) {
    io.out('Nothing was sent. You will not be asked again.');
  } else if (!(await deliver(io, send, summary))) {
    io.err(`It could not be sent. ${VPN_HINT}`);
    io.err('To try again or copy the text, run: npx overgranted feedback');
  }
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

  const first = positionals[0];
  const command = first === 'fix' || first === 'undo' || first === 'feedback' ? first : 'report';
  const extra = positionals.slice(command === 'report' ? 0 : 1);
  if (extra.length > 0) throw new UsageError(`Unknown argument: ${extra[0]}`);
  if (command !== 'report' && values.json) {
    throw new UsageError(`--json does not work with ${command}.`);
  }
  if (values.force && command !== 'undo') throw new UsageError('--force only works with undo.');

  if (values.check && command !== 'report') {
    throw new UsageError('--check only works with the report.');
  }
  for (const name of ['problems', 'servers'] as const) {
    if (values[name] && (command !== 'report' || values.json)) {
      throw new UsageError(
        `--${name} only works with the normal report. The JSON report always lists everything.`,
      );
    }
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
    if (!isYes(await io.ask('Restore these files? [y/N] '))) {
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

  io.progress?.('Reading settings and session history...');
  const collected = await collect({
    home: io.home,
    cwd: io.cwd,
    all: values.all,
    managedFile: io.managedFile,
  });
  io.progress?.(
    `Checking ${collected.rules.length} rules against ${collected.calls.length} recorded actions...`,
  );
  const matched = match(collected);
  const assessment = assess(collected, matched);
  io.progress?.('');

  if (command === 'report') {
    const format = values.json ? 'json' : 'terminal';
    const options = { allServers: values.servers, allProblems: values.problems };
    io.out(render(collected, matched, assessment, format, options));
    if (!values.json && !values.check) {
      await offerToShare(io, renderFeedback(collected, matched, assessment, await version()));
    }
    return values.check && needsWork(assessment) ? CHECK_FAILED : 0;
  }

  if (command === 'feedback') {
    const summary = renderFeedback(collected, matched, assessment, await version());
    io.out(FEEDBACK_INTRO);
    io.out(boxed(summary));
    if (io.ask && io.send) {
      if (!isYes(await io.ask('Send this text to the author? [y/N] '))) {
        io.out('Nothing was sent.');
        return 0;
      }
      if (await deliver(io, io.send, summary)) return 0;
      io.err(`It could not be sent. ${VPN_HINT}`);
      io.out(COPY_IT);
      return 1;
    }
    io.out(`Nothing was sent. ${COPY_IT}`);
    return 0;
  }

  const plan = await planFix(collected, assessment, join(io.home, '.claude', 'settings.json'));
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

/** Returns the exit code: 0 fine, 1 failed, 2 wrong usage, 3 when --check found a problem. */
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
