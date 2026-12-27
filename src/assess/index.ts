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
import { findSensitiveReads } from './sensitive.js';

/** Points lost per finding, and the most one kind can cost. */
const POINTS = {
  bypass: { each: 40, max: 40 },
  anyCommand: { each: 30, max: 30 },
  secret: { each: 25, max: 25 },
  risky: { each: 10, max: 30 },
  /** Broad risky rules that are in use. Half the price, because they serve a purpose. */
  riskyUsed: { each: 5, max: 15 },
  sensitive: { each: 5, max: 15 },
  unused: { each: 1, max: 10 },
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
  const spent: Record<Kind, number> = {
    bypass: 0,
    anyCommand: 0,
    secret: 0,
    risky: 0,
    riskyUsed: 0,
    sensitive: 0,
    unused: 0,
  };
  const charge = (kind: Kind, count = 1) => {
    const points = Math.min(POINTS[kind].each * count, POINTS[kind].max - spent[kind]);
    spent[kind] += points;
    return points;
  };
  const add = (finding: Finding) =>
    findings.push({ ...finding, title: clean(finding.title, 160), reason: clean(finding.reason) });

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
        : `Claude can run every ${tools} command without asking. Once this is removed, Claude asks first unless a narrower rule allows the command.`,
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
      next = ' Once it is removed, Claude asks first, and your narrower rules keep working.';
    } else next = ' Once it is removed, Claude asks first.';
    const without =
      risk.files === 'read'
        ? 'without asking, including ones with passwords and keys'
        : 'without asking';
    add({
      id: `risky-${++number}`,
      severity: 'medium',
      title: `Can ${what}: ${clean(rule.raw, 90)}`,
      reason: unused
        ? `This rule lets Claude ${what} ${without}, and it was not used ${periodOf(usages, now)}.`
        : `This rule lets Claude ${what} ${without}.${next}`,
      points: secret ? 0 : unused ? charge('risky') : broad ? charge('riskyUsed') : 0,
      ruleIds: usages.map(({ rule: same }) => same.id),
      ...(!secret && { suggestion: ask ? ('ask' as const) : ('remove' as const) }),
    });
  }

  for (const [kind, { count, places }] of findSensitiveReads(collected.calls)) {
    add({
      id: `sensitive-read-${kind.id}`,
      severity: 'medium',
      title: `Claude read ${kind.label} ${plural(count, 'time')}`,
      reason:
        'Files like this often hold passwords or keys, which then become part of the conversation.',
      points: charge('sensitive'),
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
  return { score, grade: gradeOf(score), findings };
}
