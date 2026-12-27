import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, expect, test, vi } from 'vitest';
import { HELP } from '../../src/run.js';
import { ago, allow, createWorld } from './world.js';

const system = vi.hoisted(() => ({ home: undefined as string | undefined }));
vi.mock('node:os', async (original) => {
  const real = await original<typeof import('node:os')>();
  return { ...real, homedir: () => system.home ?? real.homedir() };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test.each(
  [
    ['--nope'],
    ['-x'],
    ['--json=yes'],
    ['report'],
    ['fix', 'extra'],
    ['undo', 'extra'],
    ['--html'],
    ['--json', '--servers'],
    ['--json', '--problems'],
    ['fix', '--json'],
    ['fix', '--problems'],
    ['fix', '--force'],
    ['fix', '--servers'],
    ['undo', '--json'],
    ['undo', '--servers'],
    ['--force'],
  ].map((args) => ({ args, line: args.join(' ') })),
)('wrong usage: $line', async ({ args }) => {
  const world = await createWorld();
  const result = await world.go(args);
  expect(result).toMatchObject({ code: 2, out: '', progress: [] });
  expect(result.err).toContain('--help');
});

test('options may come in any order', async () => {
  const world = await createWorld({ user: allow('Bash(ls)') });
  for (const args of [
    ['--all', '--servers'],
    ['--json', '--all'],
    ['--problems', '--all'],
  ]) {
    expect(await world.go(args)).toMatchObject({ code: 0, err: '' });
  }
  expect(await world.go(['--all', 'fix'], [''])).toMatchObject({ code: 0, err: '' });
});

test('help and version work without a home folder', async () => {
  const world = await createWorld();
  const nowhere = { home: join(world.home, 'missing'), cwd: join(world.home, 'missing') };
  for (const flag of ['--help', '-h']) {
    expect(await world.go([flag], undefined, nowhere)).toMatchObject({ code: 0, out: HELP });
  }
  for (const flag of ['--version', '-v']) {
    const { code, out } = await world.go([flag], undefined, nowhere);
    expect(code).toBe(0);
    expect(out).toMatch(/^\d+\.\d+\.\d+/);
  }
  expect((await world.go([], undefined, nowhere)).code).toBe(0);
});

test('a bad grade still exits with 0, and a failure with 1', async () => {
  const world = await createWorld({
    user: { permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(*)'] } },
  });
  expect(await world.go([])).toMatchObject({ code: 0, err: '' });
  expect((await world.go([], undefined, { customConfigDir: true })).err).toContain(
    'CLAUDE_CONFIG_DIR',
  );
  expect((await world.go(['undo'], ['y'])).err).toBe('There is no fix to undo.');
});

test('an unclear choice is asked again, and three unclear ones change nothing', async () => {
  const world = await createWorld({ user: allow('Bash(*)', 'Bash(rm *)') });
  const before = await readFile(world.paths.user, 'utf8');
  for (const bad of ['0', '3', '1-9', '2-1', 'y', '1;2', '-1', '1.5', '１']) {
    const result = await world.go(['fix'], [bad, bad, bad, 'all']);
    expect(result.questions, bad).toHaveLength(3);
    expect(result.err).toContain('Type numbers from 1 to 2');
    expect(result.out).toContain('Nothing was changed.');
  }
  expect(await readFile(world.paths.user, 'utf8')).toBe(before);

  const second = await world.go(['fix'], ['what', '2']);
  expect(second.questions).toHaveLength(2);
  expect(second.out).toContain('Done. 1 changed, 1 left');
  expect(JSON.parse(await readFile(world.paths.user, 'utf8'))).toEqual(allow('Bash(*)'));
});

test('without a prompt, fix and undo change nothing and exit with 1', async () => {
  const world = await createWorld({ user: allow('Bash(*)') });
  const before = await readFile(world.paths.user, 'utf8');
  const fix = await world.go(['fix']);
  expect(fix.code).toBe(1);
  expect(fix.err).toContain('Nothing was changed');
  expect(await readFile(world.paths.user, 'utf8')).toBe(before);

  await world.go(['fix'], ['all']);
  const after = await readFile(world.paths.user, 'utf8');
  expect((await world.go(['undo'])).code).toBe(1);
  expect((await world.go(['undo'], ['maybe'])).out).toContain('Nothing was changed.');
  expect(await readFile(world.paths.user, 'utf8')).toBe(after);
});

test('a prompt that is cancelled changes nothing and exits with 1', async () => {
  const world = await createWorld({ user: allow('Bash(*)') });
  const before = await readFile(world.paths.user, 'utf8');
  const ask = () => Promise.reject(new Error('Aborted with Ctrl+C'));
  expect((await world.go(['fix'], [], { ask })).code).toBe(1);
  expect(await readFile(world.paths.user, 'utf8')).toBe(before);
});

test('undo keeps later edits unless forced', async () => {
  const world = await createWorld({ user: allow('Bash(*)') });
  const before = await readFile(world.paths.user, 'utf8');
  await world.go(['fix'], ['all']);
  await writeFile(world.paths.user, '{"later":true}');
  expect((await world.go(['undo'], ['y'])).questions).toEqual([]);
  expect(await readFile(world.paths.user, 'utf8')).toBe('{"later":true}');
  expect((await world.go(['undo', '--force'], ['y'])).code).toBe(0);
  expect(await readFile(world.paths.user, 'utf8')).toBe(before);
});

test('progress stays out of the output and is cleared at the end', async () => {
  const world = await createWorld({ user: allow('Bash(ls)') });
  for (const args of [[], ['--json'], ['fix']]) {
    const { out, err, progress } = await world.go(args);
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.at(-1)).toBe('');
    expect(`${out}${err}`).not.toMatch(/Reading settings|Checking \d+ rules/);
  }
  const { out } = await world.go(['--json']);
  expect(out.startsWith('{')).toBe(true);
  expect(JSON.parse(out)).toMatchObject({ schemaVersion: 1 });
});

test('the real entry point sends errors to stderr and sets the exit code', async () => {
  system.home = (await createWorld()).home;
  const out = vi.spyOn(console, 'log').mockImplementation(() => {});
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { argv, exitCode } = process;
  try {
    // These commands never read the machine's managed settings.
    for (const [arg, code] of [
      ['--nope', 2],
      ['undo', 1],
      ['--help', 0],
    ] as const) {
      out.mockClear();
      err.mockClear();
      process.argv = ['node', 'cli.js', arg];
      vi.resetModules();
      await import('../../src/cli.js');
      expect(process.exitCode).toBe(code);
      expect([out.mock.calls.length > 0, err.mock.calls.length > 0]).toEqual([!code, code > 0]);
    }
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    system.home = undefined;
  }
});

test('the prompt ends when the input ends', async () => {
  const world = await createWorld({ user: allow('Bash(*)') });
  await world.go(['fix'], ['all']);
  system.home = world.home;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const output = Object.assign(new PassThrough(), { isTTY: true });
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as never);
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(output as never);
  const { argv, exitCode } = process;
  try {
    process.argv = ['node', 'cli.js', 'undo'];
    vi.resetModules();
    const done = import('../../src/cli.js').then(() => 'finished');
    await vi.waitFor(() => expect(String(output.read() ?? '')).toContain('Restore'));
    input.end();
    const late = new Promise((resolve) => setTimeout(resolve, 300, 'still waiting'));
    expect(await Promise.race([done, late])).toBe('finished');
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    system.home = undefined;
  }
});

test.each([
  [{}, 0],
  [allow('Bash(ls)'), 0],
  [allow('Bash(rm -rf dist)'), 0],
  [allow('Bash(rm *)'), 3],
  [{ permissions: { defaultMode: 'bypassPermissions' } }, 3],
  ['{ broken', 3],
])('--check with %j exits with %i', async (user, code) => {
  const world = await createWorld({ user });
  for (const format of [[], ['--json']]) {
    expect((await world.go(['--check', ...format])).code).toBe(code);
    expect((await world.go(format)).code).toBe(0);
  }
  expect((await world.go(['fix', '--check'])).code).toBe(2);
});

test('sessions with permission checks off are found in the history', async () => {
  const world = await createWorld();
  const line = (sessionId: string, permissionMode: string) =>
    JSON.stringify({
      type: 'user',
      sessionId,
      permissionMode,
      timestamp: ago(3),
      cwd: world.project,
    });
  await world.write({ history: [line('a', 'default'), line('a', 'bypassPermissions')] });
  const { json } = await world.reports();
  expect(json.findings.map(({ title }) => title)).toEqual([
    '1 session ran with permission checks off',
  ]);
});
