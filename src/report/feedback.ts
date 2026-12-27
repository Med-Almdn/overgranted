import type { Assessment, Collected, Matched } from '../types.js';
import { buildView, plural } from './model.js';

const SYSTEMS: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
};

/**
 * A summary that is safe to send to another person: only numbers and this tool's own words.
 * Never add rules, commands, names, paths, dates or warnings here.
 */
export function renderFeedback(
  collected: Collected,
  matched: Matched,
  assessment: Assessment,
  version: string,
): string {
  const view = buildView(collected, matched, assessment);
  const { counts, history, servers } = view;
  const use = history.available
    ? ` (${counts.used ?? 0} used, ${counts.notUsed ?? 0} not used, ${counts.couldNotTell ?? 0} could not tell)`
    : '';
  const called = servers.filter(({ status }) => status === 'used').length;

  const problems = new Map<string, { count: number; points: number; severity: string }>();
  for (const { id, title, severity, points } of assessment.findings) {
    // Only the titles of risky rules quote something from the settings, after the colon.
    const name = id.startsWith('risky-') ? title.replace(/: .*$/s, '') : title;
    const key = `${severity} ${name}`;
    const entry = problems.get(key) ?? { count: 0, points: 0, severity };
    problems.set(key, { ...entry, count: entry.count + 1, points: entry.points + points });
  }

  return [
    `overgranted ${version} feedback`,
    `System: ${SYSTEMS[process.platform] ?? 'Other'}, Node.js ${process.versions.node.split('.')[0]}`,
    `Grade: ${view.grade}${view.score === null ? '' : `, ${view.score} out of 100`}`,
    `Allow rules: ${counts.allow}${use}`,
    `Ask rules: ${counts.ask}`,
    `Deny rules: ${counts.deny}`,
    `MCP servers: ${servers.length}${history.available ? ` (${called} used)` : ''}`,
    `History: ${plural(history.days ?? 0, 'day')}, ${plural(history.files, 'file')}, ${plural(collected.calls.length, 'action')}${history.incomplete ? ', some could not be read' : ''}`,
    `Warnings: ${view.warnings.length}`,
    `Problems: ${assessment.findings.length}`,
    ...[...problems].map(([key, { count, points, severity }]) => {
      const name = key.slice(severity.length + 1);
      return `- ${severity}, ${points} points: ${name}${count > 1 ? ` (${count} rules)` : ''}`;
    }),
  ].join('\n');
}
