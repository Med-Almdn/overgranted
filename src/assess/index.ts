import { stripControl } from '../shared/sanitize.js';
import type {
  Assessment,
  Collected,
  Finding,
  Grade,
  Matched,
  Rule,
  RuleUsage,
  Severity,
} from '../types.js';
import { containsSecret, redact } from './redact.js';
import { allowsAnyCommand, findRisk, isCovered, isWider, parseRule, type Risk } from './risks.js';
import { findSensitiveReads, isDenied } from './sensitive.js';

/**
 * Points lost per kind: for the first finding, for each one after it, and at most.
 * The first ones are set so that an open problem alone gives the grade that fits it:
 * no checks F, any command D, almost any command C, another risky rule B.
 */
const POINTS = {
  bypass: { first: 45, next: 0, max: 45 },
  anyCommand: { first: 35, next: 0, max: 35 },
  secret: { first: 25, next: 0, max: 25 },
  anyCode: { first: 21, next: 2, max: 25 },
  risky: { first: 11, next: 10, max: 31 },
  /** Broad risky rules that are in use. Later ones cost less, because they serve a purpose. */
  riskyUsed: { first: 11, next: 3, max: 20 },
  /** Exact commands, such as `rm -rf dist`, that were not used. */
  narrow: { first: 2, next: 2, max: 10 },
  bypassSessions: { first: 11, next: 0, max: 11 },
  sensitive: { first: 5, next: 5, max: 15 },
  unused: { first: 1, next: 1, max: 10 },
} as const;
type Kind = keyof typeof POINTS;

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** Control characters go first, because they could split a secret and hide it from redact. */
function clean(text: string, max = 300): string {
  const safe = redact(stripControl(text)).replace(/\s+/g, ' ').trim();
  return safe.length > max ? `${safe.slice(0, max - 3)}...` : safe;
}

const hasSecret = (rule: Rule) => containsSecret(stripControl(rule.raw));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The shortest period that is true for every rule in the group. */
function periodOf(usages: RuleUsage[], now: Date): string {
  const starts = usages.map(({ since }) => Date.parse(since ?? ''));
  const length = now.getTime() - Math.max(...starts);
  if (!Number.isFinite(length) || length < 0) return 'in the available history';
  const days = Math.max(1, Math.ceil(length / 86_400_000));
  return days === 1 ? 'in the last day' : `in the last ${days} days`;
}

function gradeOf(score: number): Grade {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  return score >= 60 ? 'D' : 'F';
}

export function assess(collected: Collected, matched: Matched, now = new Date()): Assessment {
  const findings: Finding[] = [];
  const spent = new Map<Kind, number>();
  const charge = (kind: Kind, count = 1) => {
    const { first, next, max } = POINTS[kind];
    const before = spent.get(kind) ?? 0;
    const after = Math.min(max, before === 0 ? first + next * (count - 1) : before + next * count);
    spent.set(kind, after);
    return after - before;
  };
  const add = (finding: Finding) =>
    findings.push({ ...finding, title: clean(finding.title, 160), reason: clean(finding.reason) });

  /** What happens once a rule is gone depends on the mode. */
  const asks =
    collected.defaultMode === 'dontAsk'
      ? 'Claude can no longer do this'
      : collected.defaultMode === 'auto'
        ? 'Claude Code checks each use first'
        : 'Claude asks first';

  /** Removing a rule changes nothing while all checks are off. */
  const afterwards = (text: string) =>
    collected.defaultMode === 'bypassPermissions'
      ? ' Removing it has no effect until permission checks are turned back on.'
      : text;

  const hasHistory = collected.calls.length > 0 && !collected.history.incomplete;
  const isUnused = ({ rule, count, confidence }: RuleUsage) =>
    hasHistory && rule.decision === 'allow' && confidence === 'exact' && count === 0;

  if (collected.defaultMode === 'bypassPermissions') {
    add({
      id: 'bypass-permissions',
      severity: 'high',
      title: 'Permission checks are turned off',
      reason:
        'The default mode is bypassPermissions, so Claude runs almost everything without asking.',
      points: charge('bypass'),
      ruleIds: [],
    });
  }

  const recent = (collected.bypassSessions ?? []).filter(
    (date) => now.getTime() - Date.parse(date) < 30 * 86_400_000,
  );
  if (recent.length > 0 && collected.defaultMode !== 'bypassPermissions') {
    add({
      id: 'bypass-sessions',
      severity: 'medium',
      title: `${plural(recent.length, 'session')} ran with permission checks off`,
      reason:
        'This was in the last 30 days. In that mode, Claude runs almost everything without asking, whatever your allow rules say.',
      points: charge('bypassSessions'),
      ruleIds: [],
    });
  }

  const guards = collected.rules.filter((rule) => rule.decision !== 'allow');
  const open = matched.usage.filter(
    ({ rule }) => rule.decision === 'allow' && !guards.some((guard) => isCovered(rule, guard)),
  );

  // Any command
  const anyCommand = open.filter(({ rule }) => allowsAnyCommand(parseRule(rule.raw)));
  for (const unused of [false, true]) {
    const group = anyCommand.filter((usage) => isUnused(usage) === unused);
    if (group.length === 0) continue;
    const tools = [...new Set(group.map(({ rule }) => parseRule(rule.raw).tool))].join(' and ');
    add({
      id: unused ? 'any-command-unused' : 'any-command',
      severity: 'high',
      title: `Any ${tools} command is allowed`,
      reason: unused
        ? `Claude can run every ${tools} command without asking, and this was not used ${periodOf(group, now)}.`
        : `Claude can run every ${tools} command without asking.${afterwards(` Once this is removed, ${asks} unless a narrower rule allows the command.`)}`,
      points: charge('anyCommand'),
      ruleIds: group.map(({ rule }) => rule.id),
      // Never 'ask': an ask rule wins over every narrower allow rule.
      suggestion: 'remove',
    });
  }

  // Secrets. A deny or ask rule is reported but must stay, because removing it would add access.
  const secretRules = matched.usage.map(({ rule }) => rule).filter(hasSecret);
  for (const allowed of [true, false]) {
    const group = secretRules.filter((rule) => (rule.decision === 'allow') === allowed);
    if (group.length === 0) continue;
    const kind = allowed ? 'allow' : 'deny or ask';
    add({
      id: allowed ? 'secret-in-rule' : 'secret-in-guard-rule',
      severity: 'high',
      title: `Password or key saved in ${plural(group.length, `${kind} rule`)}`,
      reason: `Anyone who can open the settings file can read it, so replace the password or key with a new one${allowed ? '' : ' and edit the rule by hand'}.`,
      points: allowed ? charge('secret') : 0,
      ruleIds: group.map((rule) => rule.id),
      ...(allowed && { suggestion: 'remove' as const }),
    });
  }

  // Risky rules. The same rule in several files is one finding.
  const handled = new Set([
    ...anyCommand.map(({ rule }) => rule.id),
    ...secretRules.map((r) => r.id),
  ]);
  const risky = new Map<string, { usages: RuleUsage[]; risk: Risk; unused: boolean }>();
  const staying: Rule[] = [];
  for (const usage of open) {
    const { rule } = usage;
    if (anyCommand.includes(usage)) continue;
    const risk = findRisk(rule);
    const unused = isUnused(usage);
    if (!unused && !risk?.broad && !hasSecret(rule)) staying.push(rule);
    if (!risk) continue;
    // A narrow rule that is in use was a deliberate choice.
    if (!unused && usage.count > 0 && !risk.broad) continue;
    const key = `${unused} ${hasSecret(rule)} ${rule.raw}`;
    const entry = risky.get(key) ?? { usages: [], risk, unused };
    entry.usages.push(usage);
    risky.set(key, entry);
  }
  let number = 0;
  for (const { usages, risk, unused } of risky.values()) {
    const { what, broad } = risk;
    const rule = (usages[0] as RuleUsage).rule;
    // Already charged as a secret, which also decides what to do with the rule.
    const secret = hasSecret(rule);
    for (const { rule: same } of usages) handled.add(same.id);
    const some = (others: Rule[], test: (rule: Rule, other: Rule) => boolean) =>
      usages.some(({ rule: own }) => others.some((other) => test(own, other)));
    // Without the rule Claude asks anyway, and an ask rule would also stop narrower allow rules.
    // Asking is only better if the action would stay allowed.
    const hasNarrower = some(collected.rules, isWider);
    const stillAllowed = some(staying, (own, other) => isWider(other, own));
    const ask = !unused && !hasNarrower && (risk.better === 'ask' || stillAllowed);
    let next = '';
    if (secret) next = '';
    else if (ask) next = ' If you change it to ask, Claude checks with you each time.';
    else if (risk.files === 'read') {
      next =
        ' Once it is removed, Claude still reads project files but asks for files outside the project.';
    } else if (risk.files === 'edit') {
      next =
        ' Once it is removed, Claude asks before edits, unless your mode accepts them, and for files outside the project.';
    } else if (hasNarrower) {
      next = ` Once it is removed, ${asks}, and your narrower rules keep working.`;
    } else next = ` Once it is removed, ${asks}.`;
    const without =
      risk.files === 'read'
        ? 'without asking, including ones with passwords and keys'
        : 'without asking';
    const kind = !broad
      ? 'narrow'
      : risk.anyCode || risk.files === 'edit'
        ? 'anyCode'
        : unused
          ? 'risky'
          : 'riskyUsed';
    add({
      id: `risky-${++number}`,
      severity: broad || secret ? 'medium' : 'low',
      title: `Can ${what}: ${clean(rule.raw, 90)}`,
      reason: unused
        ? `This rule lets Claude ${what} ${without}, and it was not used ${periodOf(usages, now)}.`
        : `This rule lets Claude ${what} ${without}.${next && afterwards(next)}`,
      points: secret ? 0 : charge(kind),
      ruleIds: usages.map(({ rule: same }) => same.id),
      ...(!secret && { suggestion: ask ? ('ask' as const) : ('remove' as const) }),
    });
  }

  const denied = collected.rules
    .filter((r) => r.decision === 'deny' && (r.scope === 'user' || r.scope === 'managed'))
    .map((rule) => rule.raw);
  for (const [kind, { count, places, deny }] of findSensitiveReads(collected.calls)) {
    const missing = deny.filter((rule) => !isDenied(rule, denied));
    const blocked = missing.length === 0;
    add({
      id: `sensitive-read-${kind.id}`,
      severity: blocked ? 'low' : 'medium',
      title: `Claude read ${kind.label} ${plural(count, 'time')}`,
      reason: blocked
        ? 'Your deny rules now cover the files that were read. Replace any password or key that was read before.'
        : 'Files like this often hold passwords or keys, which can end up in the conversation.',
      points: blocked ? 0 : charge('sensitive'),
      ...(!blocked && { denyRules: missing }),
      ruleIds: [],
      places: places.map((place) => ({ ...place, project: clean(place.project, 80) })),
    });
  }

  const unused = open.filter((usage) => isUnused(usage) && !handled.has(usage.rule.id));
  if (unused.length > 0) {
    add({
      id: 'unused-rules',
      severity: 'low',
      title: `${plural(unused.length, 'other permission')} not used`,
      reason: `${unused.length === 1 ? 'This rule was' : 'These rules were'} not used ${periodOf(unused, now)}, so removing ${unused.length === 1 ? 'it' : 'them'} should change little.`,
      points: charge('unused', unused.length),
      ruleIds: unused.map(({ rule }) => rule.id),
      suggestion: 'remove',
    });
  }

  const bySeverity = (a: Finding, b: Finding) =>
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.points - a.points;
  findings.sort(bySeverity);
  // The score stops at 0, so later findings lose what no longer fits.
  let score = 100;
  for (const finding of findings) {
    finding.points = Math.min(finding.points, score);
    score -= finding.points;
  }
  findings.sort(bySeverity);
  if (collected.settingsIncomplete) return { score, grade: '?', findings };
  // An A would say that access is limited, when there was nothing to look at.
  const noData =
    collected.rules.length + collected.servers.length + collected.calls.length === 0 &&
    findings.length === 0;
  return noData
    ? { score, grade: '?', noData, findings }
    : { score, grade: gradeOf(score), findings };
}
