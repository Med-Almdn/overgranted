import { styleText } from 'node:util';
import type { Severity } from '../types.js';
import {
  certaintySentence,
  fixText,
  historySentence,
  placeText,
  plural,
  SERVER_NOTE,
  serverText,
  skippedSentence,
  usageSentence,
  type View,
  type ViewRule,
} from './model.js';

type Style = Parameters<typeof styleText>[0];

const WIDTH = 80;
const MAX_FINDINGS = 8;
const MAX_RULES = 3;
const MAX_PLACES = 5;
const MAX_SERVERS = 20;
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
  /** List every MCP server, however many there are. */
  allServers?: boolean;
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

  const gradeStyle: Style =
    view.grade === 'A' || view.grade === 'B'
      ? ['bold', 'green']
      : view.grade === 'C'
        ? ['bold', 'yellow']
        : ['bold', 'red'];
  out.push(
    `${paint('bold', 'overgranted')}  Claude Code permission report`,
    '',
    `  ${paint(gradeStyle, `Grade ${view.grade}`)}   ${view.score} out of 100   ${view.verdict}`,
    '',
  );
  text(usageSentence(view));
  const certainty = certaintySentence(view);
  if (certainty) text(certainty);

  heading(view.findings.length ? 'Problems, most serious first' : 'Problems');
  if (view.findings.length === 0) {
    text('No problems found.');
  }
  const indent = 17;
  const ruleLine = (rule: ViewRule) => {
    const where = ` (${rule.scope})`;
    return `${' '.repeat(indent)}${shorten(rule.text, WIDTH - indent - where.length)}${paint('dim', where)}`;
  };
  view.findings.slice(0, MAX_FINDINGS).forEach((finding, index) => {
    if (index > 0) out.push('');
    const label = paint(SEVERITY_STYLE[finding.severity], pad(finding.severity.toUpperCase(), 6));
    const points = (finding.points > 0 ? `-${finding.points}` : '0').padStart(5);
    const [first = '', ...rest] = wrap(finding.title, WIDTH - indent);
    out.push(`  ${label}${points}    ${paint('bold', first)}`);
    for (const line of rest) out.push(' '.repeat(indent) + paint('bold', line));
    text(finding.reason, indent);
    for (const rule of finding.rules.slice(0, MAX_RULES)) out.push(ruleLine(rule));
    if (finding.rules.length > MAX_RULES) {
      text(`and ${plural(finding.rules.length - MAX_RULES, 'more rule')}`, indent);
    }
    for (const place of finding.places.slice(0, MAX_PLACES)) {
      text(`${place.project}: ${placeText(place)}`, indent);
    }
    if (finding.places.length > MAX_PLACES) {
      text(`and ${plural(finding.places.length - MAX_PLACES, 'more project')}`, indent);
    }
    const fix = fixText(finding);
    if (fix) text(`Fix: ${fix}`, indent);
  });
  const hidden = view.findings.length - MAX_FINDINGS;
  if (hidden > 0) {
    out.push('');
    text(`${plural(hidden, 'more problem')}. See all of them with: npx overgranted --html`);
  }

  heading('MCP servers');
  if (view.servers.length === 0) text('None configured.');
  const servers = options.allServers ? view.servers : view.servers.slice(0, MAX_SERVERS);
  const nameWidth = Math.min(36, Math.max(0, ...servers.map((server) => cells(server.name))));
  for (const server of servers) {
    out.push(`  ${pad(shorten(server.name, nameWidth), nameWidth)}   ${serverText(server, view)}`);
  }
  const more = view.servers.length - servers.length;
  const noted = servers.some((server) => server.status === 'not-used');
  if (more > 0) text(`and ${more} more. List them all with: npx overgranted --servers`);
  if (noted) text(SERVER_NOTE);

  heading('History checked');
  text(historySentence(view));
  const skipped = skippedSentence(view);
  if (skipped) text(skipped);

  if (view.warnings.length > 0) {
    heading('Warnings');
    for (const warning of view.warnings.slice(0, MAX_WARNINGS)) text(warning);
    if (view.warnings.length > MAX_WARNINGS) {
      text(`and ${plural(view.warnings.length - MAX_WARNINGS, 'more warning')}`);
    }
  }

  heading('What this report cannot see');
  for (const limit of view.limits) text(limit);

  if (view.fixable > 0) {
    heading('Next step');
    text(
      `Preview the suggested fixes for ${plural(view.fixable, 'rule')}. Nothing changes until you agree.`,
    );
    out.push('', `  ${paint('bold', 'npx overgranted fix')}`);
  }
  return `${out.join('\n')}\n`;
}
