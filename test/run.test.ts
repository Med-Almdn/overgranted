import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { parseChoice, run } from '../src/run.js';
import { createFakeHome, FAKE_SECRET, type FakeHome } from './fixtures/home.js';

let fake: FakeHome;
let output: string[];

beforeEach(async () => {
  fake = await createFakeHome();
  output = [];
});

function go(args: string[], answer?: boolean | string) {
  const yes = args[0] === 'fix' ? 'all' : 'y';
  const text = typeof answer === 'string' ? answer : answer ? yes : '';
  return run(args, {
    home: fake.home,
    cwd: fake.project,
    managedFile: fake.managedFile,
    out: (text) => output.push(text),
    err: (text) => output.push(text),
    ask: answer === undefined ? undefined : async () => text,
  });
}

const files = () => [
  join(fake.home, '.claude', 'settings.json'),
  join(fake.project, '.claude', 'settings.json'),
  join(fake.project, '.claude', 'settings.local.json'),
];
const contents = () => Promise.all(files().map((file) => readFile(file, 'utf8')));

test('the report shows a grade, hides the secret and changes nothing', async () => {
  const before = await contents();
  expect(await go([])).toBe(0);
  expect(output.join('\n')).toMatch(/\bF\b/);
  expect(output.join('\n')).not.toContain(FAKE_SECRET);
  expect(await contents()).toEqual(before);
  await expect(stat(join(fake.home, '.overgranted'))).rejects.toThrow();
});

test('--json prints valid JSON without the secret', async () => {
  expect(await go(['--json'])).toBe(0);
  expect(JSON.parse(output.join('\n'))).toMatchObject({ schemaVersion: 1 });
  expect(output.join('\n')).not.toContain(FAKE_SECRET);
});

test('--html saves a page and refuses to replace another file', async () => {
  expect(await go(['--html', 'out.html'])).toBe(0);
  expect(await readFile(join(fake.project, 'out.html'), 'utf8')).not.toContain(FAKE_SECRET);
  await writeFile(join(fake.project, 'notes.html'), 'my notes');
  expect(await go(['--html', 'notes.html'])).toBe(1);
  expect(await readFile(join(fake.project, 'notes.html'), 'utf8')).toBe('my notes');
});

test('fix changes nothing without a yes', async () => {
  const before = await contents();
  expect(await go(['fix'], false)).toBe(0);
  expect(await go(['fix'])).toBe(1);
  expect(await contents()).toEqual(before);
});

test('fix improves the settings and undo restores them exactly', async () => {
  const before = await contents();
  expect(await go(['fix'], true)).toBe(0);
  const after = await contents();
  expect(after).not.toEqual(before);
  const allow = after.flatMap((text) => JSON.parse(text).permissions?.allow ?? []);
  expect(allow).not.toContain('Bash(*)');
  expect(allow).toContain('Bash(git status)');
  expect(await go(['undo'], false)).toBe(0);
  expect(await go(['undo'])).toBe(1);
  expect(await contents()).toEqual(after);
  expect(await go(['undo'], true)).toBe(0);
  expect(await contents()).toEqual(before);
  expect(output.join('\n')).not.toContain(FAKE_SECRET);
});

test('fix applies only the chosen changes', async () => {
  const before = await contents();
  expect(await go(['fix'], 'everything')).toBe(0);
  expect(await go(['fix'], 'y')).toBe(0);
  expect(await go(['fix'], '99')).toBe(0);
  expect(await contents()).toEqual(before);

  output.length = 0;
  await go(['fix'], '');
  const removed = (number: number) =>
    new RegExp(`^  ${number}\\. Remove "([^"]+)"`, 'm').exec(output.join('\n'))?.[1];
  const [first, second] = [removed(1), removed(2)];
  expect(first && second).toBeTruthy();
  expect(await go(['fix'], '2')).toBe(0);
  const allow = (await contents()).flatMap((text) => JSON.parse(text).permissions?.allow ?? []);
  expect(allow).toContain(first);
  expect(allow).not.toContain(second);
  expect(output.join('\n')).toContain('Done. 1 changed');
  expect(await go(['undo'], true)).toBe(0);
  expect(await contents()).toEqual(before);
});

test('choices are read strictly', () => {
  expect(parseChoice('1, 3', 4)).toEqual([0, 2]);
  expect(parseChoice('3 1 1', 4)).toEqual([0, 2]);
  expect(parseChoice('2 - 4', 4)).toEqual([1, 2, 3]);
  expect(parseChoice(' ALL ', 2)).toEqual([0, 1]);
  for (const none of ['', ' ', 'n', 'No', 'none']) expect(parseChoice(none, 4)).toEqual([]);
  for (const bad of ['0', '5', '1,5', '3-2', '1,x', 'yes', '-1', '1.5', ',', '1-', '9999999']) {
    expect(parseChoice(bad, 4)).toBeUndefined();
  }
});

test('undo restores only the backup that was shown', async () => {
  expect(await go(['fix'], true)).toBe(0);
  const settings = join(fake.home, '.claude', 'settings.json');
  await writeFile(settings, '{"changed":true}');
  expect(await go(['undo'], true)).toBe(1);
  expect(await readFile(settings, 'utf8')).toBe('{"changed":true}');
  output.length = 0;
  expect(await go(['undo'])).toBe(0);
  expect(output.join('\n')).toContain('--force');
});

test('--html keeps a file that only mentions the tool', async () => {
  await writeFile(join(fake.project, 'notes.md'), 'my notes about overgranted');
  expect(await go(['--html', 'notes.md'])).toBe(1);
  expect(await go(['--html', 'fix'])).toBe(2);
  expect(await readFile(join(fake.project, 'notes.md'), 'utf8')).toBe('my notes about overgranted');
  expect(await go(['--html'])).toBe(0);
  expect(await go(['--html'])).toBe(0);
});

test('wrong usage returns 2', async () => {
  expect(await go(['--nope'])).toBe(2);
  expect(await go(['fxi'])).toBe(2);
  expect(await go(['fix', '--json'])).toBe(2);
  expect(await go(['fix', '--servers'])).toBe(2);
  expect(await go(['--html', '--servers'])).toBe(2);
  expect(await go(['--servers'])).toBe(0);
});
