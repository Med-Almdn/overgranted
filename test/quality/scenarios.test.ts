import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
// @ts-expect-error The inbox is plain JavaScript.
import { isSummary } from '../../inbox/worker.js';
import { callLine, FAKE_SECRET } from '../fixtures/home.js';
import { checkAll, checkFormatsAgree, checkSafeText, SAYS_UNUSED } from './checks.js';
import { ago, allow, createWorld, type Files, searches } from './world.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const flat = (text: string) => text.replace(/\s+/g, ' ');
const servers = (count: number) => ({
  mcpServers: Object.fromEntries(Array.from({ length: count }, (_, i) => [`server-${i + 1}`, {}])),
});

test('a brand new user gets a clean report without claims about use', async () => {
  const reports = await (await createWorld()).reports();
  checkAll(reports);
  expect(flat(reports.terminal)).toContain('Grade ? Not enough data to grade');
  expect(reports.terminal).not.toContain('Access is well limited');
  expect(reports.json).toMatchObject({ grade: '?', score: null, findings: [], warnings: [] });
  expect(reports.json.counts).toMatchObject({ allow: 0, used: null, notUsed: null });
  expect(flat(reports.terminal)).toContain('does not say what is unused');
  expect(reports.terminal).toContain('No allow rules were found');
});

test('rules without history are judged on risk only', async () => {
  const world = await createWorld({
    user: allow('Bash(rm *)', 'Bash(git status)'),
    mcp: servers(2),
  });
  const reports = await world.reports();
  checkAll(reports);
  expect(reports.json.findings).toHaveLength(1);
  expect(new Set(reports.json.rules.map((rule) => rule.status))).toEqual(new Set(['no-history']));
  expect(new Set(reports.json.mcpServers.map((s) => s.status))).toEqual(new Set(['no-history']));
});

test('harmless rules without history do not get a confident verdict', async () => {
  const { json, terminal } = await (
    await createWorld({ user: allow('Bash(git status)') })
  ).reports();
  expect(json.grade).toBe('A');
  expect(terminal).toContain('Not enough history to be certain');
});

test.each([
  ['19 actions over 30 days', 19, 30, false],
  ['20 actions over 6 days', 20, 6, false],
  ['20 actions over 8 days', 20, 8, true],
])('%s: unused is claimed only with enough history', async (_name, count, days, claimed) => {
  const world = await createWorld({ user: allow('Bash(rm *)', 'Bash(ls)'), mcp: servers(1) });
  await world.write({
    user: allow('Bash(rm *)', 'Bash(ls)'),
    mcp: servers(1),
    history: searches(world.project, count, days),
  });
  const reports = await world.reports();
  checkAll(reports);
  const status = claimed ? 'not-used' : 'could-not-tell';
  for (const item of [...reports.json.rules, ...reports.json.mcpServers]) {
    expect(item).toMatchObject({ status, count: claimed ? 0 : null });
  }
  expect(SAYS_UNUSED.test(flat(reports.terminal))).toBe(claimed);
});

test('a heavy user sees exact counts for every scope', async () => {
  const world = await createWorld();
  const at = (i: number) => ago(1 + (i % 40), i);
  await world.write({
    user: allow('Bash(npm test *)', 'mcp__mail__send_message', 'Bash(docker ps)'),
    project: { permissions: { allow: ['Edit(/src/**)'], ask: ['Bash(git push *)'] } },
    local: allow('Bash(git status)'),
    managed: { permissions: { allow: ['Bash(rm *)'], deny: ['WebFetch'] } },
    home: { mcpServers: { mail: { env: { KEY: FAKE_SECRET } }, idle: {} } },
    history: [
      ...searches(world.project, 500, 40),
      ...Array.from({ length: 300 }, (_, i) =>
        callLine('Bash', { command: `npm test ${i}` }, at(i), world.project),
      ),
      ...Array.from({ length: 200 }, (_, i) =>
        callLine('Bash', { command: 'git status', description: `${i}` }, at(i), world.project),
      ),
      callLine('mcp__mail__send_message', { to: 'x' }, ago(3), world.project),
      callLine('Edit', { file_path: join(world.project, 'src', 'a.ts') }, ago(2), world.project),
      callLine('Read', { file_path: join(world.project, '.env') }, ago(2), world.project),
    ],
  });
  const reports = await world.reports();
  checkAll(reports);
  checkSafeText(reports, [FAKE_SECRET]);
  const count = Object.fromEntries(reports.json.rules.map(({ rule, count }) => [rule, count]));
  expect(count).toMatchObject({
    'Bash(npm test *)': 300,
    mcp__mail__send_message: 1,
    'Bash(docker ps)': 0,
    'Edit(/src/**)': 1,
    'Bash(git status)': 200,
    'Bash(rm *)': 0,
  });
  expect(new Set(reports.json.rules.map((rule) => rule.scope))).toEqual(
    new Set(['user', 'project', 'local', 'managed']),
  );
  expect(reports.json.mcpServers.map(({ name, count: calls }) => [name, calls])).toEqual([
    ['mail', 1],
    ['idle', 0],
  ]);
});

test('managed rules are reported, but never offered as a fix', async () => {
  const world = await createWorld({ managed: allow('Bash(*)') });
  const reports = await world.reports();
  checkAll(reports);
  expect(reports.json).toMatchObject({ fixable: 0 });
  expect(flat((await world.go(['--problems'])).out)).toContain('Set by your organization');
  expect(reports.terminal).not.toContain('npx overgranted fix');
  const fix = await world.go(['fix'], ['all']);
  expect(fix).toMatchObject({ code: 0, questions: [] });
  expect(fix.out).toContain('Your organization manages it');
});

test('damaged history lines are counted, and then nothing is called unused', async () => {
  const world = await createWorld();
  await world.write({
    user: allow('Bash(rm *)', 'Bash(ls)'),
    mcp: servers(1),
    history: [...searches(world.project, 50, 30), '{"type":"assistant","message":{"cont'],
  });
  const reports = await world.reports();
  checkAll(reports);
  expect(reports.json.history).toMatchObject({ skippedLines: 1, incomplete: true });
  expect(reports.json.counts).toMatchObject({ notUsed: 0, couldNotTell: 2 });
  const text = flat(reports.terminal);
  expect(text).toContain('Some history could not be read, so nothing is called unused.');
  expect(text).toContain('1 history line could not be read');
});

test('a damaged line that held no tool call does not weaken the report', async () => {
  const world = await createWorld();
  await world.write({
    user: allow('Bash(ls)'),
    history: [...searches(world.project, 50, 30), '{"type":"user","message":{"cont'],
  });
  const reports = await world.reports();
  checkAll(reports);
  expect(reports.json.history).toMatchObject({ skippedLines: 1, incomplete: false });
  expect(reports.json.counts.notUsed).toBe(1);
});

test('a damaged settings file is named in every format and the other files still count', async () => {
  const world = await createWorld({
    user: `{"permissions": {"allow": ["Bash(x ${FAKE_SECRET})",]}}`,
    local: allow('Bash(*)'),
  });
  const reports = await world.reports();
  checkAll(reports);
  checkSafeText(reports, [FAKE_SECRET]);
  expect(reports.json).toMatchObject({ counts: { allow: 1 } });
  expect(reports.json.warnings.join()).toContain('not valid JSON');
  expect(flat(reports.terminal)).toContain('not valid JSON');
});

test.each<[string, Files, string]>([
  ['an allow rule', { user: allow('Bash(ls)') }, 'A'],
  ['a deny rule', { user: { permissions: { deny: ['Read(./.env)'] } } }, 'A'],
  ['a server', { mcp: { mcpServers: { mail: { command: 'mail' } } } }, 'A'],
  ['checks turned off', { user: { permissions: { defaultMode: 'bypassPermissions' } } }, 'F'],
])('%s alone is enough to get a grade', async (_, files, grade) => {
  const { json, terminal } = await (await createWorld(files)).reports();
  expect(json.grade).toBe(grade);
  expect(terminal).not.toContain('Not enough data to grade');
});

test('past calls alone are enough to get a grade', async () => {
  const world = await createWorld();
  await world.write({ history: searches(world.project, 5, 3) });
  expect((await world.reports()).json).toMatchObject({ grade: 'A', score: 100 });
});

test('the inbox accepts the summary of a report without data', async () => {
  const { out } = await (await createWorld()).go(['feedback']);
  const summary = /-{60}\n([\s\S]+?)\n-{60}/.exec(out)?.[1] ?? '';
  expect(summary).toContain('\nGrade: ?\n');
  expect(isSummary(summary)).toBe(true);
});

test('unreadable settings do not get the verdict "Access is well limited"', async () => {
  const world = await createWorld({ user: '{"permissions": {"allow": ["Bash(*)",]}}' });
  const { json, terminal } = await world.reports();
  expect(json.warnings).toHaveLength(1);
  expect(terminal).not.toContain('Access is well limited');
});

test('with checks turned off, the report does not promise that Claude will ask', async () => {
  const world = await createWorld({
    user: { permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(*)', 'Bash(rm *)'] } },
  });
  const reports = await world.reports();
  checkAll(reports);
  for (const text of [flat(reports.terminal), reports.jsonText]) {
    expect(text).not.toMatch(/Claude asks first|Claude will then ask/);
  }
});

test('the next step is offered only if fix has something to change', async () => {
  const world = await createWorld();
  await world.write({
    history: [callLine('Read', { file_path: join(world.project, '.env') }, ago(2), world.project)],
  });
  const { terminal } = await world.reports();
  const fix = await world.go(['fix'], ['']);
  expect(terminal.includes('npx overgranted fix')).toBe(!fix.out.includes('nothing to change'));
});

test('a read that failed is not reported as a read', async () => {
  const world = await createWorld();
  const line = callLine('Read', { file_path: join(world.project, '.env') }, ago(2), world.project);
  const result = {
    type: 'user',
    timestamp: ago(2),
    cwd: world.project,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: JSON.parse(line).message.content[0].id,
          is_error: true,
          content: 'File does not exist.',
        },
      ],
    },
  };
  await world.write({ history: [line, JSON.stringify(result)] });
  const { json } = await world.reports();
  expect(json.findings.map(({ title }) => title)).toEqual([]);
});

test('--all adds the rules of other projects from the history', async () => {
  const world = await createWorld();
  const other = join(dirname(world.project), 'blog');
  await mkdir(join(other, '.claude'), { recursive: true });
  await writeFile(
    join(other, '.claude', 'settings.local.json'),
    JSON.stringify(allow('Bash(rm *)')),
  );
  await world.write({ local: allow('Bash(ls)'), history: searches(other, 30, 20) });
  const one = await world.reports();
  const all = await world.reports('--all');
  checkAll(one);
  checkAll(all);
  expect(one.json.rules.map((rule) => rule.rule)).toEqual(['Bash(ls)']);
  // All recorded actions belong to the other project, so only its rule can be judged.
  expect(all.json.rules.map(({ rule, status }) => [rule, status])).toEqual([
    ['Bash(ls)', 'could-not-tell'],
    ['Bash(rm *)', 'not-used'],
  ]);
});

test('the terminal counts the servers, --servers and JSON list them all', async () => {
  const world = await createWorld({ mcp: servers(25) });
  const reports = await world.reports();
  checkFormatsAgree(reports);
  const listed = (text: string) => new Set(text.match(/server-\d+/g)).size;
  expect(listed(reports.terminal)).toBe(0);
  expect(reports.terminal).toContain('25 MCP servers configured');
  const full = await world.go(['--servers']);
  expect(listed(full.out)).toBe(25);
  expect(full.out).not.toContain('--servers');
  expect(reports.json.mcpServers).toHaveLength(25);
});
