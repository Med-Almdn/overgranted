import { redact } from '../assess/redact.js';
import { MIN_CALLS, MIN_DAYS } from '../match/index.js';
import { stripControl } from '../shared/sanitize.js';
import type { Assessment, Collected, Decision, Grade, Matched, Scope, Severity } from '../types.js';

export type UseStatus = 'used' | 'not-used' | 'could-not-tell' | 'no-history';

export interface ViewRule {
  /** Position-based, because the original id may be built from the rule text. */
  id: string;
  text: string;
  decision: Decision;
  scope: Scope;
  file: string;
  status: UseStatus;
  /** Null when the number is unknown. */
  count: number | null;
  /** Some calls could not be checked, so the real count may be higher. */
  atLeast: boolean;
  lastUsed: string | null;
  /** Oldest call where the rule could have applied. */
  since: string | null;
}

export interface ViewPlace {
  project: string;
  count: number;
  from: string | null;
  to: string | null;
}

export interface ViewFinding {
  id: string;
  severity: Severity;
  title: string;
  reason: string;
  points: number;
  rules: ViewRule[];
  /** Where sensitive files were read, most recent first. */
  places: ViewPlace[];
  suggestion: 'remove' | 'ask' | null;
  anyCommand: boolean;
  /** Deny rules that would block this from now on. */
  denyRules: string[];
  /** Rules that `overgranted fix` is able to change. */
  fixable: number;
}

export interface ViewServer {
  name: string;
  scopes: Scope[];
  files: string[];
  status: UseStatus;
  count: number | null;
}

/** Everything the reports may show. All text is redacted and free of control characters. */
export interface View {
  grade: Grade;
  /** Null when there is no grade. */
  score: number | null;
  /** There is no grade because nothing was found to check. */
  noData: boolean;
  verdict: string;
  defaultMode: string | null;
  history: {
    available: boolean;
    from: string | null;
    to: string | null;
    days: number | null;
    files: number;
    skippedLines: number;
    incomplete: boolean;
  };
  /** For example "in the last 30 days". */
  period: string;
  counts: {
    allow: number;
    used: number | null;
    notUsed: number | null;
    couldNotTell: number | null;
    ask: number;
    deny: number;
  };
  rules: ViewRule[];
  findings: ViewFinding[];
  servers: ViewServer[];
  warnings: string[];
  limits: string[];
  fixable: number;
}

const VERDICTS: Record<Grade, string> = {
  '?': 'No grade, because a settings file could not be read',
  A: 'Access is well limited',
  B: 'Good, with small gaps',
  C: 'Some access to tighten',
  D: 'Too much access',
  F: 'Serious access problems',
};

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
const DAY = 86_400_000;

/** Makes untrusted text safe to show on one line. */
export function clean(text: string): string {
  // Invisible characters go first, so they cannot split a secret and hide it from redact().
  return redact(stripControl(text)).replace(/\s+/g, ' ').trim();
}

function isoOrNull(value: string | undefined): string | null {
  const time = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** "20 Dec 2026", always in UTC. */
export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function daysSince(iso: string | null, now: Date): number | null {
  return iso ? Math.max(1, Math.ceil((now.getTime() - Date.parse(iso)) / DAY)) : null;
}

function periodText(days: number | null): string {
  if (days === null) return 'in the history that was found';
  return days === 1 ? 'in the last day' : `in the last ${days} days`;
}

/** A count is null when the number of uses is not certain. */
function statusOf(count: number | null, hasHistory: boolean, incomplete: boolean): UseStatus {
  if (!hasHistory) return 'no-history';
  if (count === null) return 'could-not-tell';
  if (count > 0) return 'used';
  return incomplete ? 'could-not-tell' : 'not-used';
}

export function buildView(
  collected: Collected,
  matched: Matched,
  assessment: Assessment,
  now = new Date(),
): View {
  const available = collected.calls.length > 0;
  const incomplete = collected.history.incomplete === true;
  const from = isoOrNull(collected.history.from);
  const days = daysSince(from, now);
  const period = periodText(days);
  const oldest = Date.parse(collected.history.from ?? '');
  const thin =
    collected.calls.length < MIN_CALLS || !(now.getTime() - oldest >= MIN_DAYS * 86_400_000);

  const byOriginalId = new Map<string, ViewRule>();
  const rules = matched.usage.map((usage, index): ViewRule => {
    // One certain use proves that a rule is used, even if other calls could not be checked.
    const exact = usage.confidence === 'exact';
    const status = statusOf(exact || usage.count > 0 ? usage.count : null, available, incomplete);
    const since = isoOrNull(usage.since);
    const known = status === 'used' || status === 'not-used';
    const rule: ViewRule = {
      id: `r${index + 1}`,
      text: clean(usage.rule.raw),
      decision: usage.rule.decision,
      scope: usage.rule.scope,
      file: clean(usage.rule.file),
      status,
      count: known ? usage.count : null,
      atLeast: status === 'used' && !exact,
      lastUsed: status === 'used' ? isoOrNull(usage.lastUsed) : null,
      since,
    };
    byOriginalId.set(usage.rule.id, rule);
    return rule;
  });

  const fixableIds = new Set<string>();
  const findings = assessment.findings
    .map((finding): ViewFinding => {
      const affected = finding.ruleIds.flatMap((id) => byOriginalId.get(id) ?? []);
      const changeable = finding.suggestion
        ? affected.filter((rule) => rule.decision === 'allow' && rule.scope !== 'managed')
        : [];
      for (const rule of changeable) fixableIds.add(rule.id);
      let id = finding.id;
      for (const original of finding.ruleIds) {
        id = id.replaceAll(original, byOriginalId.get(original)?.id ?? 'rule');
      }
      return {
        id: clean(id),
        severity: finding.severity,
        title: clean(finding.title),
        reason: clean(finding.reason),
        points: finding.points,
        rules: affected,
        places: (finding.places ?? []).map((place) => ({
          project: clean(place.project),
          count: place.count,
          from: isoOrNull(place.from),
          to: isoOrNull(place.to),
        })),
        suggestion: finding.suggestion ?? null,
        anyCommand: finding.id === 'any-command' || finding.id === 'any-command-unused',
        denyRules: (finding.denyRules ?? []).map(clean),
        fixable: changeable.length,
      };
    })
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.points - a.points);

  const servers = new Map<string, ViewServer>();
  for (const server of collected.servers) {
    const count = Object.hasOwn(matched.serverUse, server.name)
      ? (matched.serverUse[server.name] ?? null)
      : null;
    const file = clean(server.file);
    const known = servers.get(server.name);
    if (known) {
      if (!known.scopes.includes(server.scope)) known.scopes.push(server.scope);
      if (!known.files.includes(file)) known.files.push(file);
      continue;
    }
    // A server needs the same evidence as a rule before it is called unused.
    const status = statusOf(count, available, incomplete || thin);
    servers.set(server.name, {
      name: clean(server.name),
      scopes: [server.scope],
      files: [file],
      status,
      count: status === 'used' || status === 'not-used' ? count : null,
    });
  }

  const allow = rules.filter((rule) => rule.decision === 'allow');
  const withStatus = (status: UseStatus) =>
    available ? allow.filter((rule) => rule.status === status).length : null;

  const unknown = allow.filter((rule) => rule.count === null).length;
  const uncertain = assessment.grade === 'A' && unknown * 2 > allow.length;

  return {
    grade: assessment.grade,
    score: assessment.grade === '?' ? null : Math.round(assessment.score),
    noData: assessment.noData === true,
    verdict: assessment.noData
      ? 'Not enough data to grade'
      : uncertain
        ? 'Not enough history to be certain'
        : VERDICTS[assessment.grade],
    defaultMode: collected.defaultMode ? clean(collected.defaultMode) : null,
    history: {
      available,
      from,
      to: isoOrNull(collected.history.to),
      days,
      files: collected.history.files,
      skippedLines: collected.history.skippedLines,
      incomplete,
    },
    period,
    counts: {
      allow: allow.length,
      used: withStatus('used'),
      notUsed: withStatus('not-used'),
      couldNotTell: withStatus('could-not-tell'),
      ask: rules.filter((rule) => rule.decision === 'ask').length,
      deny: rules.filter((rule) => rule.decision === 'deny').length,
    },
    rules,
    findings,
    servers: [...servers.values()],
    warnings: collected.warnings.map(clean),
    limits: [
      'Old sessions may have been deleted, so earlier use may not show here.',
      'A script that Claude started can act without leaving a record in the history.',
      'Sandboxed commands can use a WebFetch rule without leaving a record.',
    ],
    fixable: fixableIds.size,
  };
}

export const scoreText = ({ score }: View) =>
  score === null ? 'not graded' : `${score} out of 100`;

/** One sentence about how the allow rules were used. */
export function usageSentence(view: View): string {
  const { allow, used, notUsed, couldNotTell } = view.counts;
  if (allow === 0) return 'No allow rules were found.';
  const total = plural(allow, 'allow rule');
  if (!view.history.available) {
    if (view.history.incomplete) return `${total}. No history could be read.`;
    return `${total}. No history was found, so this report cannot say which ones are used.`;
  }
  const parts = [`${used} used ${view.period}`];
  if (!view.history.incomplete) parts.push(`${notUsed} not used`);
  if (couldNotTell) parts.push(`${couldNotTell} could not tell`);
  return `${total}: ${parts.join(', ')}.`;
}

/** Start of the collector warning that matters enough to sit next to the grade. */
const WRONG_FOLDER = "Run this in the project's main folder";

/** Says, near the top, why this report may be missing something. */
export function doubtSentence(view: View): string | null {
  const folder = view.warnings.find((warning) => warning.startsWith(WRONG_FOLDER));
  const broken =
    view.score === null && !view.noData
      ? `Rules may be missing from this report. ${view.warnings[0] ?? ''}. Correct the file, then run this again.`
      : undefined;
  const lost = view.history.incomplete
    ? 'Some history could not be read, so nothing is called unused.'
    : undefined;
  return [broken, folder, lost].filter(Boolean).join(' ') || null;
}

export const COULD_NOT_TELL =
  '"Could not tell" means too little history (a rule needs at least 20 recorded actions over 7 days before it is called unused) or a rule form that cannot be checked for certain.';

/** For example "9 problems: 1 high, 8 medium". */
export function problemsSentence({ findings, noData }: View): string {
  if (noData) {
    return 'No rules, MCP servers or past tool calls were found, so there was nothing to check. Run this on the computer and account where you use Claude Code.';
  }
  if (findings.length === 0) return 'No problems found.';
  const counts = (['high', 'medium', 'low'] as const)
    .map((level) => [findings.filter(({ severity }) => severity === level).length, level] as const)
    .filter(([count]) => count > 0)
    .map(([count, level]) => `${count} ${level}`);
  return `${plural(findings.length, 'problem')}: ${counts.join(', ')}`;
}

/** One sentence about all MCP servers together. */
export function serversSentence(view: View): string {
  const { servers, history, period } = view;
  if (servers.length === 0) return 'No MCP servers configured.';
  const total = `${plural(servers.length, 'MCP server')} configured`;
  if (!history.available) return `${total}. No history to check them against.`;
  const count = (status: UseStatus) => servers.filter((server) => server.status === status).length;
  const [used, idle, unsure] = [count('used'), count('not-used'), count('could-not-tell')];
  if (idle === servers.length) return `${total}. No calls found ${period}.`;
  const parts = [`${used} used ${period}`];
  if (idle) parts.push(`${idle} with no calls found`);
  if (unsure) parts.push(`${unsure} could not tell`);
  return `${total}: ${parts.join(', ')}.`;
}

export function historySentence(view: View): string {
  const { available, from, to, files } = view.history;
  if (!available) {
    return 'No past tool calls were found. This report covers risks only and does not say what is unused.';
  }
  const source = `from ${plural(files, 'session file')}`;
  if (!from) return `Tool calls ${source}. The dates could not be read.`;
  return `${formatDate(from)} to ${to ? formatDate(to) : 'today'}, ${source}.`;
}

export function skippedSentence(view: View): string | null {
  const { skippedLines } = view.history;
  if (skippedLines === 0) return null;
  return `${plural(skippedLines, 'history line')} could not be read and ${skippedLines === 1 ? 'was' : 'were'} skipped.`;
}

export const SERVER_NOTE =
  'Only calls made through Claude Code are counted. Settings do not say when a server was added, so a new one can show no calls.';

export function serverText({ status, count }: ViewServer, view: View): string {
  switch (status) {
    case 'used':
      return plural(count ?? 0, 'time');
    case 'not-used':
      return `No calls found ${view.period}`;
    case 'could-not-tell':
      return 'Could not tell';
    case 'no-history':
      return 'No history';
  }
}

/** For example "3 times, 2 Dec 2026 to 9 Dec 2026". */
export function placeText({ count, from, to }: ViewPlace): string {
  const times = plural(count, 'time');
  if (!from || !to) return `${times}, date unknown`;
  const [first, last] = [formatDate(from), formatDate(to)];
  return `${times}, ${first === last ? first : `${first} to ${last}`}`;
}

export function fixText(finding: ViewFinding): string | null {
  if (!finding.suggestion) return null;
  if (finding.rules.length > 0 && finding.fixable === 0) {
    return 'Set by your organization. Ask them to change it.';
  }
  const target = finding.rules.length === 1 ? 'this rule' : 'these rules';
  if (finding.suggestion === 'remove' && finding.anyCommand) {
    return `Remove ${target}. Narrower rules you have keep working.`;
  }
  return finding.suggestion === 'remove'
    ? `Remove ${target}.`
    : `Change ${target} to "ask", so Claude checks with you first.`;
}
