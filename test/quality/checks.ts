import { expect } from 'vitest';
import type { Reports } from './world.js';

const flat = (text: string) => text.replace(/\s+/g, ' ');

/** Text that says something was not used. Notes about limits do not match. */
export const SAYS_UNUSED = /(?:was|were) not used|permissions? not used|Not used in|No calls found/;

const gradeFor = (score: number) =>
  score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';

/** Score, points and grade must follow the rules in the README. */
export function checkScore({ json }: Reports): void {
  if (json.score === null) {
    expect(json.grade).toBe('?');
    return;
  }
  const lost = json.findings.reduce((sum, finding) => sum + finding.points, 0);
  expect(100 - json.score).toBe(lost);
  expect(json.grade).toBe(gradeFor(json.score));
  // An A means that no rule with a medium or high problem is open.
  const serious = json.findings.some(
    ({ id, severity, ruleIds, points }) =>
      severity !== 'low' && points > 0 && (ruleIds.length > 0 || id === 'bypass-permissions'),
  );
  if (serious) expect(json.grade).not.toBe('A');
}

/** The terminal and the JSON must tell the same story. */
export function checkFormatsAgree({ json, terminal }: Reports): void {
  const { grade, score, counts, findings } = json;
  const points = score === null ? 'not graded' : `${score} out of 100`;
  expect(terminal).toContain(`Grade ${grade}   ${score === null ? '' : points}`);

  const total = `${counts.allow} allow rule${counts.allow === 1 ? '' : 's'}`;
  const start =
    counts.allow === 0
      ? 'No allow rules were found.'
      : counts.used === null
        ? `${total}. No history`
        : `${total}: ${counts.used} used `;
  expect(flat(terminal)).toContain(start);
  if (counts.allow > 0 && counts.used !== null && !json.history.incomplete) {
    expect(flat(terminal)).toContain(`, ${counts.notUsed} not used`);
  }
  const byStatus = (status: string) =>
    json.rules.filter((rule) => rule.decision === 'allow' && rule.status === status).length;
  if (counts.used !== null) {
    expect(byStatus('used')).toBe(counts.used);
    expect(byStatus('not-used')).toBe(counts.notUsed);
    expect(byStatus('could-not-tell')).toBe(counts.couldNotTell);
  }

  const lines = [...terminal.matchAll(/^ {2}(HIGH|MEDIUM|LOW) +-?(\d+) {2}/gm)];
  expect(lines.map(([, severity, points]) => [severity?.toLowerCase(), Number(points)])).toEqual(
    findings.slice(0, 10).map(({ severity, points }) => [severity, points]),
  );
  if (findings.length > 10) expect(terminal).toContain(`${findings.length - 10} more problem`);
}

/** Nothing may be called unused unless a rule or server has that status. */
export function checkNothingUnproven({ json, terminal, jsonText }: Reports): void {
  const unused = [...json.rules, ...json.mcpServers].some(({ status }) => status === 'not-used');
  if (unused) return;
  for (const text of [flat(terminal), jsonText]) expect(text).not.toMatch(SAYS_UNUSED);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: the test looks for them
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/;

export function checkSafeText(reports: Reports, secrets: string[]): void {
  for (const text of [reports.terminal, reports.jsonText]) {
    for (const secret of secrets) expect(text).not.toContain(secret);
    expect(text).not.toMatch(CONTROL);
  }
}

export function checkAll(reports: Reports): void {
  checkScore(reports);
  checkFormatsAgree(reports);
  checkNothingUnproven(reports);
}
