import { styleText } from 'node:util';
import type { Severity } from '../types.js';
import {
  COULD_NOT_TELL,
  doubtSentence,
  fixText,
  historySentence,
  placeText,
  plural,
  problemsSentence,
  SERVER_NOTE,
  scoreText,
  serversSentence,
  serverText,
  skippedSentence,
  usageSentence,
  type View,
  type ViewFinding,
} from './model.js';

type Style = Parameters<typeof styleText>[0];

const WIDTH = 80;
/** Where the text of a problem starts. */
const INDENT = 15;
/** Width of the names in front of the facts, with the space before and after. */
const LABEL = 12;
const MAX_TITLE = 44;
const MAX_FINDINGS = 10;
const MAX_WARNINGS = 5;
const WIDE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;

const SEVERITY_STYLE: Record<Severity, Style> = {
  high: ['bold', 'red'],
  medium: ['bold', 'yellow'],
  low: 'bold',
};

export function supportsColor(stream: NodeJS.WriteStream = process.stdout): boolean {
  if (process.env.NO_COLOR) return false;
  return stream.isTTY === true && stream.hasColors?.() === true;
}

/** Terminal cells taken by the text. */
export function cells(text: string): number {
  let total = 0;
  for (const char of text) total += WIDE.test(char) ? 2 : 1;
  return total;
}

function take(chars: string[], limit: number): string[] {
  const taken: string[] = [];
  let used = 0;
  for (const char of chars) {
    used += cells(char);
    if (used > limit) break;
    taken.push(char);
  }
  return taken;
}

/** Shortens in the middle, since both ends of a rule or path matter. */
export function shorten(text: string, width: number): string {
  if (cells(text) <= width) return text;
  const chars = [...text];
  const head = take(chars, Math.ceil((width - 3) * 0.6));
  const tail = take(chars.reverse(), width - 3 - cells(head.join(''))).reverse();
  return `${head.join('')}...${tail.join('')}`;
}

export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const part of text.split(' ')) {
    const word = shorten(part, width);
    if (line && cells(line) + 1 + cells(word) > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function pad(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - cells(text)));
}

export interface TerminalOptions {
  /** List every MCP server instead of one line about all of them. */
  allServers?: boolean;
  /** Explain every problem instead of giving each one line. */
  allProblems?: boolean;
}

/** What a problem is about, in a few characters: a rule or a file name. */
function targetOf(finding: ViewFinding): string {
  const [rule] = finding.rules;
  if (rule) return rule.text;
  return (
    finding.denyRules.map((deny) => /^Read\(\/\/\*\*\/(.+)\)$/.exec(deny)?.[1] ?? deny)[0] ?? ''
  );
}

/** The title without the part that is shown next to it. */
function shortTitle(finding: ViewFinding, target: string): string {
  if (!target) return finding.title;
  return finding.id.startsWith('risky-')
    ? finding.title.replace(/: .*$/, '')
    : finding.title.replace(/ \([^()]*\)/, '');
}

export function renderTerminal(
  view: View,
  options: TerminalOptions = {},
  color = supportsColor(),
): string {
  const paint = (style: Style, text: string) =>
    color ? styleText(style, text, { validateStream: false }) : text;
  const out: string[] = [];
  const text = (value: string, indent = 2) => {
    for (const line of wrap(value, WIDTH - indent)) out.push(' '.repeat(indent) + line);
  };
  const heading = (value: string) => out.push('', paint('bold', value));
  /** A label, then text that stays in its own column. */
  const row = (label: string, value: string) =>
    wrap(value, WIDTH - LABEL).forEach((line, index) => {
      out.push(`  ${paint('dim', pad(index === 0 ? label : '', LABEL - 2))}${line}`);
    });

  const gradeStyle: Style =
    view.grade === 'A' || view.grade === 'B'
      ? ['bold', 'green']
      : view.grade === 'C' || view.noData
        ? ['bold', 'yellow']
        : ['bold', 'red'];
  out.push(
    `${paint('bold', 'overgranted')}  Claude Code permission report`,
    '',
    `  ${paint(gradeStyle, `Grade ${view.grade}`)}   ${view.score === null ? '' : `${scoreText(view)}   `}${view.verdict}`,
  );
  text(problemsSentence(view));
  const doubt = doubtSentence(view);
  if (doubt) {
    out.push('');
    text(doubt);
  }

  const start = (finding: ViewFinding) => {
    const label = paint(SEVERITY_STYLE[finding.severity], pad(finding.severity.toUpperCase(), 6));
    return `  ${label}${(finding.points > 0 ? `-${finding.points}` : '0').padStart(5)}  `;
  };

  const showShort = () => {
    const shown = view.findings.slice(0, MAX_FINDINGS).map((finding) => {
      const target = targetOf(finding);
      return { finding, target, title: shortTitle(finding, target) };
    });
    const column = Math.min(MAX_TITLE, Math.max(0, ...shown.map(({ title }) => cells(title))));
    if (shown.length > 0) out.push('');
    for (const { finding, target, title } of shown) {
      const [first = '', ...rest] = wrap(title, target ? column : WIDTH - INDENT);
      const others = finding.rules.length > 1 ? ` +${finding.rules.length - 1}` : '';
      const room = WIDTH - INDENT - column - 2 - others.length;
      const about = target ? `  ${shorten(target, room)}${others}` : '';
      out.push(`${start(finding)}${about ? pad(first, column) : first}${paint('dim', about)}`);
      for (const line of rest) out.push(' '.repeat(INDENT) + line);
    }
    const hidden = view.findings.length - shown.length;
    if (hidden > 0) text(`and ${plural(hidden, 'more problem')}`);
  };

  const showDetails = () => {
    for (const finding of view.findings) {
      const [first = '', ...rest] = wrap(finding.title, WIDTH - INDENT);
      out.push('', start(finding) + paint('bold', first));
      for (const line of rest) out.push(' '.repeat(INDENT) + paint('bold', line));
      text(finding.reason, INDENT);
      for (const rule of finding.rules) {
        const where = ` (${rule.scope})`;
        const name = shorten(rule.text, WIDTH - INDENT - where.length);
        out.push(`${' '.repeat(INDENT)}${name}${paint('dim', where)}`);
      }
      for (const place of finding.places) text(`${place.project}: ${placeText(place)}`, INDENT);
      if (finding.denyRules.length > 0) {
        const rules = finding.denyRules.map((rule) => JSON.stringify(rule)).join(', ');
        text(`To block this, add to "deny": ${rules}`, INDENT);
      }
      const fix = fixText(finding);
      if (fix) text(`Fix: ${fix}`, INDENT);
    }
  };
  if (options.allProblems) showDetails();
  else showShort();

  out.push('');
  row('Rules', usageSentence(view));
  if (!options.allServers) row('Servers', serversSentence(view));
  const skipped = skippedSentence(view);
  row(
    'History',
    [historySentence(view), skipped, options.allProblems ? '' : 'Some actions leave no record.']
      .filter(Boolean)
      .join(' '),
  );

  if (options.allServers) {
    heading('MCP servers');
    if (view.servers.length === 0) text('None configured.');
    const width = Math.min(36, Math.max(0, ...view.servers.map(({ name }) => cells(name))));
    for (const server of view.servers) {
      out.push(`  ${pad(shorten(server.name, width), width)}   ${serverText(server, view)}`);
    }
    if (view.servers.some((server) => server.status === 'not-used')) text(SERVER_NOTE);
  }

  if (view.warnings.length > 0) {
    heading('Warnings');
    for (const warning of view.warnings.slice(0, MAX_WARNINGS)) text(warning);
    if (view.warnings.length > MAX_WARNINGS) {
      text(`and ${plural(view.warnings.length - MAX_WARNINGS, 'more warning')}`);
    }
  }

  if (options.allProblems) {
    heading('What this report cannot see');
    for (const limit of view.limits) text(limit);
    if (view.counts.couldNotTell) text(COULD_NOT_TELL);
  }

  const next: [string, string][] = [];
  if (view.fixable > 0 || view.findings.some((finding) => finding.denyRules.length > 0)) {
    next.push(['Choose fixes', 'fix']);
  }
  if (!options.allProblems && (view.findings.length > 0 || view.counts.couldNotTell)) {
    next.push(['See details', '--problems']);
  }
  if (!options.allServers && view.servers.length > 0) next.push(['List servers', '--servers']);
  if (next.length > 0) out.push('');
  for (const [label, command] of next) {
    out.push(`  ${pad(`${label}:`, 16)}${paint('bold', `npx overgranted ${command}`)}`);
  }
  return `${out.join('\n')}\n`;
}
