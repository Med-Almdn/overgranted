import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readHistory } from '../../src/collect/history.js';
import { collect } from '../../src/collect/index.js';
import { localFolders } from '../../src/collect/project.js';
import { managedPath } from '../../src/collect/settings.js';
import type { CollectOptions } from '../../src/types.js';
import { callLine, createFakeHome, FAKE_SECRET, type FakeHome } from '../fixtures/home.js';

const system = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (original) => {
  const os = await original<typeof import('node:os')>();
  return { ...os, homedir: () => system.home || os.homedir() };
});

let fake: FakeHome;
let root: string;

beforeEach(async () => {
  fake = await createFakeHome();
  root = dirname(fake.home);
});
afterEach(() => {
  system.home = '';
  return rm(root, { recursive: true, force: true });
});

const run = (extra: Partial<CollectOptions> = {}) =>
  collect({ home: fake.home, cwd: fake.project, managedFile: fake.managedFile, ...extra });

async function put(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, typeof value === 'string' ? value : JSON.stringify(value));
}
const userFile = () => join(fake.home, '.claude', 'settings.json');
const projectFile = () => join(fake.project, '.claude', 'settings.json');
const localFile = () => join(fake.project, '.claude', 'settings.local.json');
const historyFile = (...name: string[]) => join(fake.home, '.claude', 'projects', ...name);
const at = '2026-12-10T10:00:00.000Z';

/** An assistant line whose tool ids are chosen by the test. */
const line = (id: string | undefined, input: unknown, extra: object = {}) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at,
    cwd: fake.project,
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input }] },
    ...extra,
  });

describe('rules', () => {
  it('reads every layer with its decision, scope and file', async () => {
    await put(fake.managedFile, { permissions: { deny: ['WebSearch'] } });
    const { rules, warnings } = await run();
    expect(warnings).toEqual([]);
    expect(rules).toHaveLength(10);
    const pick = (raw: string) => rules.find((r) => r.raw === raw);
    expect(pick('Bash(git status)')).toMatchObject({ scope: 'user', file: userFile() });
    expect(pick('Read(./secrets/**)')).toMatchObject({ decision: 'deny', scope: 'user' });
    expect(pick('Bash(git push *)')).toMatchObject({ decision: 'ask', scope: 'project' });
    expect(pick('Bash(*)')).toMatchObject({ scope: 'local', file: localFile() });
    expect(pick('WebSearch')).toMatchObject({ scope: 'managed', file: fake.managedFile });
  });

  it('gives unique, stable ids that hold no rule text', async () => {
    await put(projectFile(), { permissions: { allow: ['Bash(ls)', 'Bash(ls)'] } });
    const ids = (await run()).rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect((await run()).rules.map((r) => r.id)).toEqual(ids);
    expect(ids.join()).not.toMatch(/Bash|ghp/);
  });

  it('does not read the same file twice when cwd is home', async () => {
    const cwd = process.platform === 'win32' ? fake.home.toUpperCase() : fake.home;
    const { rules } = await run({ cwd });
    expect(rules).toHaveLength(5);
    expect(rules.every((r) => r.scope === 'user')).toBe(true);
  });

  it('merges managed drop-ins in order', async () => {
    const dropIn = (name: string) => join(root, 'managed-settings.d', name);
    await put(fake.managedFile, { permissions: { defaultMode: 'plan', deny: ['A'] } });
    await put(dropIn('20.json'), { permissions: { defaultMode: 'dontAsk', deny: ['C'] } });
    await put(dropIn('10.json'), { permissions: { defaultMode: 'default', deny: ['B'] } });
    await put(dropIn('.hidden.json'), { permissions: { deny: ['D'] } });
    await put(dropIn('note.txt'), 'x');
    const { rules, defaultMode } = await run();
    expect(rules.filter((r) => r.scope === 'managed').map((r) => r.raw)).toEqual(['A', 'B', 'C']);
    expect(defaultMode).toBe('dontAsk');
  });

  it('warns when only managed rules count', async () => {
    await put(fake.managedFile, { allowManagedPermissionRulesOnly: true });
    expect((await run()).warnings.join()).toContain('allowManagedPermissionRulesOnly');
  });

  it('knows the documented managed paths', () => {
    expect(managedPath('win32')).toBe('C:\\Program Files\\ClaudeCode\\managed-settings.json');
    expect(managedPath('darwin')).toBe(
      '/Library/Application Support/ClaudeCode/managed-settings.json',
    );
    expect(managedPath('linux')).toBe('/etc/claude-code/managed-settings.json');
  });
});

describe('defaultMode', () => {
  const mode = (file: string, defaultMode: unknown, more: object = {}) =>
    put(file, { permissions: { defaultMode, ...more } });

  it('is absent when no file sets it', async () => {
    expect(await run()).not.toHaveProperty('defaultMode');
  });

  it('follows user < project < local < managed', async () => {
    await mode(userFile(), 'bypassPermissions');
    expect((await run()).defaultMode).toBe('bypassPermissions');
    await mode(projectFile(), 'acceptEdits');
    expect((await run()).defaultMode).toBe('acceptEdits');
    await mode(localFile(), 'plan');
    expect((await run()).defaultMode).toBe('plan');
    await mode(fake.managedFile, 'manual');
    expect((await run()).defaultMode).toBe('default');
  });

  it.each(['auto', 'bypassPermissions'])('ignores %s from project and local files', async (m) => {
    await mode(userFile(), 'acceptEdits');
    await mode(projectFile(), m);
    await mode(localFile(), m);
    const { defaultMode, warnings } = await run();
    expect(defaultMode).toBe('acceptEdits');
    expect(warnings).toHaveLength(2);
  });

  it('respects a disabled bypass or auto mode', async () => {
    await mode(userFile(), 'bypassPermissions');
    await put(projectFile(), { permissions: { disableBypassPermissionsMode: 'disable' } });
    expect((await run()).defaultMode).toBe('default');
    await mode(userFile(), 'auto');
    await put(projectFile(), { disableAutoMode: 'disable' });
    expect((await run()).defaultMode).toBe('default');
  });
});

describe('MCP servers', () => {
  it('returns names, scope and file only', async () => {
    const { servers } = await run();
    const file = join(fake.home, '.claude.json');
    expect(servers).toEqual([
      { name: 'github', scope: 'user', file },
      { name: 'mail', scope: 'local', file },
      { name: 'db', scope: 'project', file: join(fake.project, '.mcp.json') },
    ]);
    expect(JSON.stringify(servers)).not.toContain(FAKE_SECRET);
  });

  it.runIf(process.platform === 'win32')('matches project keys in any case or slash', async () => {
    const key = fake.project.replaceAll('\\', '/').toUpperCase();
    await put(join(fake.home, '.claude.json'), { projects: { [key]: { mcpServers: { x: {} } } } });
    expect((await run()).servers.map((s) => s.name)).toContain('x');
  });
});

describe('history', () => {
  beforeEach(() => rm(historyFile('made-up-shop'), { recursive: true }));

  it('keeps only tool calls and drops bulky fields', async () => {
    const edit = { file_path: 'a.ts', old_string: 'a', new_string: 'b' };
    await put(
      historyFile('b', 's.jsonl'),
      [
        JSON.stringify({ type: 'user', timestamp: '2026-12-01T10:00:00.000Z', cwd: fake.project }),
        callLine('Bash', { command: 'ls' }, '2026-12-02T10:00:00.000Z', fake.project),
        callLine('Edit', edit, at, fake.project),
        '{"type":"user", broken',
        '',
      ].join('\n'),
    );
    const { calls, history } = await run();
    const where = { project: fake.project, sessionStart: fake.project };
    expect(calls).toEqual([
      { tool: 'Bash', input: { command: 'ls' }, at: '2026-12-02T10:00:00.000Z', ...where },
      { tool: 'Edit', input: { file_path: 'a.ts' }, at, ...where },
    ]);
    expect(history).toEqual({
      from: '2026-12-02T10:00:00.000Z',
      to: at,
      files: 1,
      skippedLines: 1,
    });
  });

  it('keeps long commands whole and drops other long or nested values', async () => {
    const command = `echo ${'x'.repeat(5000)}`;
    const input = { command, note: 'y'.repeat(5000), list: [1], timeout: 5, content: 'z' };
    await put(historyFile('b', 's.jsonl'), line('long', input));
    const call = (await run()).calls.find((c) => String(c.input.command).startsWith('echo'));
    expect(call?.input).toEqual({ command, timeout: 5 });
  });

  it('reads nested subagent files and removes repeated calls', async () => {
    await put(historyFile('b', '1.jsonl'), line('one', { command: 'a' }));
    await put(
      historyFile('b', 'session', 'subagents', 'agent.jsonl'),
      [line('one', { command: 'a' }), line('two', { command: 'b' })].join('\n'),
    );
    const { calls, history } = await run();
    expect(calls.map((c) => c.input.command).filter((c) => c === 'a' || c === 'b')).toHaveLength(2);
    expect(history.files).toBe(2);
  });

  it('never picks up prompts, replies or tool results', async () => {
    const hidden = 'private words';
    await put(
      historyFile('b', 's.jsonl'),
      [
        line('u', { command: hidden }, { type: 'user' }),
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: hidden },
              { type: 'tool_result', content: hidden },
            ],
          },
        }),
      ].join('\n'),
    );
    expect(JSON.stringify(await run())).not.toContain(hidden);
  });

  it('returns calls from other projects without reading their settings', async () => {
    const other = join(root, 'work', 'other');
    await put(join(other, '.claude', 'settings.json'), { permissions: { allow: ['Other'] } });
    await put(historyFile('other', 's.jsonl'), callLine('Bash', { command: 'ls' }, at, other));
    const result = await run();
    expect(result.calls.some((c) => c.project === other)).toBe(true);
    expect(result.rules.some((r) => r.raw === 'Other')).toBe(false);
  });

  it('includes existing projects once with all', async () => {
    const other = join(root, 'work', 'other');
    await put(join(other, '.claude', 'settings.json'), {
      permissions: { allow: ['Other'], defaultMode: 'acceptEdits' },
    });
    await put(join(other, '.mcp.json'), { mcpServers: { extra: {} } });
    const variant = process.platform === 'win32' ? other.toUpperCase() : other + sep;
    await put(
      historyFile('other', 's.jsonl'),
      [other, variant, join(root, 'gone'), 'relative', '//server/share']
        .map((cwd, i) => line(`p${i}`, { command: 'ls' }, { cwd }))
        .join('\n'),
    );
    const result = await run({ all: true });
    expect(result.rules.filter((r) => r.raw === 'Other')).toHaveLength(1);
    expect(result.servers.filter((s) => s.name === 'extra')).toHaveLength(1);
    expect(result.defaultMode).toBeUndefined();
    expect(result.warnings).toEqual([]);
  });

  it('survives odd lines, CRLF, U+2028 and characters split across chunks', async () => {
    const long = `echo ${'é'.repeat(1_200_000)}`;
    await put(
      historyFile('b', 's.jsonl'),
      [
        'null',
        '[]',
        '"text"',
        '{"type":"assistant"}',
        '{"type":"assistant","message":{"content":[null,{"type":"tool_use"}]}}',
        line('sep', { command: 'a\u2028b' }),
        line('long', { command: long }),
        line(undefined, null),
        '{"type":"user", broken',
      ].join('\r\n'),
    );
    const { calls, history, warnings } = await run();
    expect(calls.some((c) => c.input.command === 'a\u2028b')).toBe(true);
    expect(calls.some((c) => c.input.command === long)).toBe(true);
    expect(calls).toHaveLength(3);
    expect(history.skippedLines).toBe(1);
    expect(warnings).toEqual([]);
  });

  it('keeps a call without a date but leaves it out of the range', async () => {
    await put(
      historyFile('b', 's.jsonl'),
      [
        line('x', { command: 'ls' }, { timestamp: 'soon' }),
        line('y', { command: 'pwd' }, { timestamp: '2026-12-05T10:00:00.000Z' }),
      ].join('\n'),
    );
    const { calls, history } = await run();
    const call = calls.find((c) => c.input.command === 'ls');
    expect(Number.isNaN(Date.parse(call?.at ?? ''))).toBe(false);
    expect(history).toMatchObject({
      from: '2026-12-05T10:00:00.000Z',
      to: '2026-12-05T10:00:00.000Z',
    });
  });

  it('sets sessionStart, using the parent session for subagents', async () => {
    const at2 = (id: string, cwd: string, extra: object = {}) =>
      line(id, { command: id }, { cwd, ...extra });
    await put(historyFile('b', 'ses.jsonl'), [at2('a', '/one'), at2('b', '/two')].join('\n'));
    await put(historyFile('b', 'ses', 'subagents', 'agent-1.jsonl'), at2('c', '/three'));
    await put(historyFile('b', 'agent-2.jsonl'), at2('d', '/four', { sessionId: 'ses' }));
    await put(historyFile('b', 'agent-3.jsonl'), at2('e', '/five', { sessionId: 'gone' }));
    const { calls } = await run();
    expect(
      Object.fromEntries(calls.map((c) => [c.input.command, [c.project, c.sessionStart]])),
    ).toEqual({
      a: ['/one', '/one'],
      b: ['/two', '/one'],
      c: ['/three', '/one'],
      d: ['/four', '/one'],
      e: ['/five', '/five'],
    });
  });

  it('reads subagent calls inside progress lines once', async () => {
    const progress = (id: string, type = 'assistant') =>
      JSON.stringify({
        type: 'progress',
        timestamp: at,
        cwd: fake.project,
        data: { message: JSON.parse(line(id, { command: id }, { type })) },
      });
    await put(
      historyFile('b', 's.jsonl'),
      [
        progress('a'),
        line('a', { command: 'a' }),
        progress('u', 'user'),
        '{"type":"progress"}',
      ].join('\n'),
    );
    expect((await run()).calls.map((c) => c.input.command)).toEqual(['a']);
  });

  it('reads transcripts that were set aside', async () => {
    await put(historyFile('b', 's.jsonl.superseded-123'), line('a', { command: 'ls' }));
    expect((await run()).calls).toHaveLength(1);
  });

  it.each([
    ['cut before tool_use', callLine('Bash', { command: 'npm test' }, at, '/shop').slice(0, 100)],
    ['no visible type', '{ broken'],
    ['type cut off', '{"type":"us'],
    ['nested type only', '{"message":{"type":"user","content":[{"type":"text","text":"a'],
    ['type after a nested one', '{"a":{"type":"user"},"type":"assistant","message":{'],
    ['progress', '{"type":"progress","data":{'],
    ['type in a string', '{"text":"\\"type\\":\\"user\\"","message":{'],
    ['two lines run together', `{"type":"user","mess${callLine('Bash', {}, at, '/shop')}`],
  ])('is incomplete after a damaged line: %s', async (_, text) => {
    await put(historyFile('b', 's.jsonl'), text);
    const { history, warnings } = await run();
    expect(history).toEqual({ files: 1, skippedLines: 1, incomplete: true });
    expect(warnings).toEqual([
      expect.stringContaining(': 1 damaged or oversized line was skipped'),
    ]);
  });

  it.each([
    '{"type":"user","message":{"content":"a',
    '{"type": "summary", "summary": "a',
    '{"message":{"type":"assistant"},"a":["x"],"type":"user","b',
  ])('stays complete after a damaged line of another type: %s', async (text) => {
    await put(historyFile('b', 's.jsonl'), text);
    const { history, warnings } = await run();
    expect(history).toEqual({ files: 1, skippedLines: 1 });
    expect(warnings).toEqual([]);
  });

  it('accepts a complete last line without a newline', async () => {
    await put(historyFile('b', 's.jsonl'), line('a', { command: 'ls' }));
    expect((await run()).history).not.toHaveProperty('incomplete');
  });

  it('uses the plural and never quotes damaged lines', async () => {
    await put(historyFile('b', 's.jsonl'), `{ ${FAKE_SECRET}\n{ ${FAKE_SECRET}`);
    const { warnings } = await run();
    expect(warnings.join()).toContain('2 damaged or oversized lines were skipped');
    expect(warnings.join()).not.toContain('ghp');
  });

  it('skips only the oversized line', async () => {
    await put(
      historyFile('b', 's.jsonl'),
      [line('a', { command: 'x'.repeat(2000) }), line('b', { command: 'ls' })].join('\n'),
    );
    const warnings: string[] = [];
    const { calls, history } = await readHistory(historyFile(), warnings, 1000);
    expect(calls.map((c) => c.input.command)).toEqual(['ls']);
    expect(history).toMatchObject({ incomplete: true, skippedLines: 1 });
    expect(warnings).toHaveLength(1);
  });

  it('reports links instead of following them', async () => {
    await mkdir(join(root, 'elsewhere'));
    await symlink(join(root, 'elsewhere'), historyFile('linked'), 'junction');
    const { warnings, history } = await run();
    expect(warnings.join()).toContain('linked');
    expect(history.incomplete).toBe(true);
  });
});

describe('subfolders', () => {
  const sub = () => join(fake.project, 'src', 'deep');
  beforeEach(() => mkdir(sub(), { recursive: true }));

  it('uses the parent project for servers and warns about rules that do not apply', async () => {
    const { rules, servers, warnings } = await run({ cwd: sub() });
    expect(rules.some((r) => r.scope === 'project')).toBe(false);
    expect(servers.map((s) => s.name).sort()).toEqual(['db', 'github', 'mail']);
    const names =
      process.platform === 'win32' ? 'settings.json and settings.local.json do' : 'settings.json';
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      `Run this in the project's main folder: ${fake.project}. Its ${names}`,
    );
    expect(warnings[0]?.startsWith("Run this in the project's main folder")).toBe(true);
  });

  it('uses the singular for one settings file', async () => {
    await rm(localFile());
    const { warnings } = await run({ cwd: sub() });
    expect(warnings[0]).toMatch(/Its settings\.json does not apply here$/);
  });

  it('never looks in the system home when another home is inspected', async () => {
    system.home = join(root, 'real');
    const cwd = join(system.home, 'temp', 'folder');
    await mkdir(join(system.home, '.git'), { recursive: true });
    await mkdir(cwd, { recursive: true });
    await put(join(system.home, '.claude', 'settings.json'), { permissions: { allow: ['Real'] } });
    await put(join(system.home, '.mcp.json'), { mcpServers: { real: {} } });
    await put(historyFile('b', 's.jsonl'), line('a', { command: 'ls' }, { cwd: system.home }));
    for (const folder of [cwd, system.home]) {
      const { rules, servers } = await run({ cwd: folder, all: true });
      expect(rules.some((r) => r.raw === 'Real')).toBe(false);
      expect(servers.some((s) => s.name === 'real')).toBe(false);
    }
    expect((await run({ cwd })).warnings).toEqual([]);
    expect(await localFolders(cwd, fake.home, 'linux')).toEqual([cwd]);
    const own = await run({ home: system.home, cwd: system.home });
    expect(own.rules.map((r) => r.raw)).toEqual(['Real']);
  });

  it.skipIf(process.platform === 'win32')('applies local rules from the git root', async () => {
    await mkdir(join(fake.project, '.git'));
    const { rules } = await run({ cwd: sub() });
    expect(rules.some((r) => r.raw === 'Bash(*)' && r.file === localFile())).toBe(true);
  });

  it('never uses home as the project', async () => {
    const cwd = join(fake.home, 'loose', 'folder');
    await mkdir(cwd, { recursive: true });
    await mkdir(join(fake.home, '.git'));
    const { warnings } = await run({ cwd });
    expect(warnings).toEqual([]);
  });

  it('finds the local settings folder for each platform', async () => {
    const { home, project } = fake;
    // root as home keeps the walk inside the temporary folder.
    expect(await localFolders(sub(), root, 'linux')).toEqual([sub()]);
    await put(join(project, '.git', 'worktrees', 'w', 'commondir'), '../..\n');
    expect(await localFolders(sub(), home, 'linux')).toEqual([sub(), project]);
    expect(await localFolders(project, home, 'linux')).toEqual([project]);
    expect(await localFolders(sub(), home, 'win32')).toEqual([sub()]);
    const tree = join(root, 'tree');
    await put(join(tree, '.git'), `gitdir: ${join(project, '.git', 'worktrees', 'w')}\n`);
    expect(await localFolders(tree, home, 'linux')).toEqual([tree, project]);
    await mkdir(join(home, '.git'));
    expect(await localFolders(join(home, 'x'), home, 'linux')).toEqual([join(home, 'x')]);
  });
});

describe('problems', () => {
  it('is silent when nothing exists', async () => {
    const empty = join(root, 'empty');
    expect(await run({ home: empty, cwd: empty })).toEqual({
      rules: [],
      calls: [],
      servers: [],
      history: { files: 0, skippedLines: 0 },
      warnings: [],
    });
  });

  it('warns about broken JSON without quoting it', async () => {
    for (const file of [userFile(), localFile(), join(fake.home, '.claude.json')]) {
      await put(file, `{ "a": ${FAKE_SECRET} }`);
    }
    const { warnings, rules } = await run();
    expect(warnings).toHaveLength(3);
    expect(warnings.join()).toContain(userFile());
    expect(warnings.join()).not.toContain('ghp');
    expect(rules).toHaveLength(2);
  });

  it('warns about wrong shapes and keeps the valid parts', async () => {
    await put(userFile(), {
      permissions: { allow: ['Read', 7, null], deny: FAKE_SECRET, defaultMode: FAKE_SECRET },
    });
    await put(projectFile(), { permissions: [FAKE_SECRET] });
    await put(localFile(), [FAKE_SECRET]);
    await put(join(fake.home, '.claude.json'), {
      mcpServers: [FAKE_SECRET],
      projects: { [fake.project]: FAKE_SECRET },
    });
    await put(join(fake.project, '.mcp.json'), { mcpServers: null });
    const { rules, servers, warnings } = await run();
    expect(rules.map((r) => r.raw)).toEqual(['Read']);
    expect(servers).toEqual([]);
    expect(warnings).toHaveLength(8);
    expect(warnings.join()).not.toContain('ghp');
  });

  it('warns about unreadable files', async () => {
    await rm(userFile());
    await mkdir(userFile());
    expect((await run()).warnings).toEqual([expect.stringContaining('EISDIR')]);
  });

  it('accepts a byte order mark and a blank file', async () => {
    await put(userFile(), `\uFEFF${await readFile(userFile(), 'utf8')}`);
    await put(localFile(), '\n');
    const { rules, warnings } = await run();
    expect(warnings).toEqual([]);
    expect(rules).toHaveLength(7);
  });
});
