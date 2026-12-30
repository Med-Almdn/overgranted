import type { Decision, Grade, Scope, Severity } from '../types.js';
import type { UseStatus, View } from './model.js';

/**
 * The --json output. Fields may be added while schemaVersion stays 1,
 * but none is renamed or removed. Secrets are hidden and dates are ISO 8601.
 */
export interface JsonReport {
  schemaVersion: 1;
  tool: 'overgranted';
  grade: Grade;
  /** 0 to 100. */
  /** Null, with grade "?", when a settings file could not be read or there was nothing to check. */
  score: number | null;
  defaultMode: string | null;
  history: {
    /** False when no past tool calls were found. Nothing is then called unused. */
    available: boolean;
    from: string | null;
    to: string | null;
    /** Days from the oldest call until now. */
    days: number | null;
    files: number;
    skippedLines: number;
    /** True when some history could not be read. Nothing is then called unused. */
    incomplete: boolean;
  };
  /** used, notUsed and couldNotTell count allow rules. They are null without history. */
  counts: {
    allow: number;
    used: number | null;
    notUsed: number | null;
    couldNotTell: number | null;
    ask: number;
    deny: number;
  };
  /** Most serious first. */
  findings: {
    id: string;
    severity: Severity;
    title: string;
    reason: string;
    points: number;
    /** Match `id` in `rules`. */
    ruleIds: string[];
    /** Where sensitive files were read, most recent first. Empty for other problems. */
    places: { project: string; count: number; from: string | null; to: string | null }[];
    suggestion: 'remove' | 'ask' | null;
    /** Deny rules that would block this from now on. */
    denyRules: string[];
  }[];
  /** `id` is valid only inside this report. `count` is null when the use is unknown. */
  rules: {
    id: string;
    rule: string;
    decision: Decision;
    scope: Scope;
    file: string;
    status: UseStatus;
    count: number | null;
    /** The real count may be higher, because some calls could not be checked. */
    atLeast: boolean;
    lastUsed: string | null;
    /** Oldest call where the rule could have applied. */
    since: string | null;
  }[];
  mcpServers: {
    name: string;
    scopes: Scope[];
    files: string[];
    status: UseStatus;
    count: number | null;
  }[];
  /** Number of rules that `overgranted fix` can change. */
  fixable: number;
  warnings: string[];
  limits: string[];
}

export function renderJson(view: View): string {
  const report: JsonReport = {
    schemaVersion: 1,
    tool: 'overgranted',
    grade: view.grade,
    score: view.score,
    defaultMode: view.defaultMode,
    history: view.history,
    counts: view.counts,
    findings: view.findings.map((finding) => ({
      id: finding.id,
      severity: finding.severity,
      title: finding.title,
      reason: finding.reason,
      points: finding.points,
      ruleIds: finding.rules.map((rule) => rule.id),
      places: finding.places,
      suggestion: finding.suggestion,
      denyRules: finding.denyRules,
    })),
    rules: view.rules.map(({ text, id, ...rest }) => ({
      id,
      rule: text,
      ...rest,
    })),
    mcpServers: view.servers,
    fixable: view.fixable,
    warnings: view.warnings,
    limits: view.limits,
  };
  return `${JSON.stringify(report, null, 2)}\n`;
}
