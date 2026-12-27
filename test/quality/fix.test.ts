import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { assess } from '../../src/assess/index.js';
import { collect } from '../../src/collect/index.js';
import { planFix } from '../../src/fix/index.js';
import { match } from '../../src/match/index.js';
import { callLine, FAKE_SECRET } from '../fixtures/home.js';
import { ago, allow, createWorld, type Random, random, searches, type World } from './world.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// As written in the file, so escapes must survive.
const RULES = [
  '"Bash(*)"',
  '"Bash(rm *)"',
  '"Bash(git status)"',
  '"Bash(echo \\u00e9 ] } , \\" \\\\)"',
  '"Bash(echo 你好 🙂)"',
  '"Read(./.env*)"',
  '"Read(~/.ssh/**)"',
  '"mcp__mail__send_message"',
  '"Edit(//**)"',
  `"Bash(curl -H 'Authorization: Bearer ${FAKE_SECRET}' https://a.example)"`,
];
const GUARDS = ['"WebFetch"', '"Bash(sudo *)"', '"Read(//**/.env)"', '"Read(./.env*)"'];

/** Settings text with known parts before and after the permissions block. */
function settingsText(r: Random) {
  const line = r.pick(['\n', '\r\n', '']);
  const unit = line ? r.pick(['  ', '    ', '\t']) : '';
  const row = (depth: number) => line + unit.repeat(depth);
  const colon = r.pick([':', ': ', ' : ']);
  const list = (items: string[]) =>
    items.length === 0
      ? r.pick(['[]', '[ ]'])
      : `[${row(3)}${items.join(`,${row(3) || r.pick(['', ' '])}`)}${row(2)}]`;
  const lists = [`"allow"${colon}${list(r.some(RULES, 0.6))}`];
  if (r.chance(0.6)) lists.push(`"ask"${colon}${list(r.some(GUARDS, 0.3))}`);
  if (r.chance(0.6)) lists.push(`"deny"${colon}${list(r.some(GUARDS, 0.3))}`);
  if (r.chance(0.5)) lists.reverse();
  const bom = r.chance(0.3) ? '\uFEFF' : '';
  const head = `${bom}{${row(1)}"note"${colon}"caf\\u00e9 é {\\"allow\\": [",${row(1)}"n"${colon}1.0e2,${row(1)}`;
  const tail = `,${row(1)}"env"${colon}{ "allow":["Bash(*)"] }${row(0)}}${r.pick(['', line])}`;
  return {
    line,
    head,
    tail,
    text: `${head}"permissions"${colon}{${row(2)}${lists.join(`,${row(2)}`)}${row(1)}}${tail}`,
  };
}

/** The same plan that `fix` shows. */
async function planOf(world: World) {
  const collected = await collect({
    home: world.home,
    cwd: world.project,
    managedFile: world.managedFile,
  });
  return planFix(collected, assess(collected, match(collected)), world.paths.user);
}

const parse = (text: string) => JSON.parse(text.replace(/^\uFEFF/, ''));
const read = (path: string) => readFile(path, 'utf8');

test('fix changes only what was chosen, and undo restores every byte', async () => {
  const world = await createWorld();
  const reads = [
    callLine('Read', { file_path: join(world.project, '.env') }, ago(2), world.project),
    callLine('Bash', { command: 'cat ~/.ssh/id_rsa' }, ago(3), world.project),
    callLine('mcp__mail__send_message', {}, ago(4), world.project),
    callLine('Bash', { command: 'cat .env.local' }, ago(5), world.project),
  ];
  const seen = new Set<string>();
  for (let seed = 1; seed <= 15; seed++) {
    const r = random(seed);
    const made = { user: settingsText(r), local: settingsText(r) };
    const history = r.chance(0.7) ? [...searches(world.project, 30, 20), ...reads] : reads;
    await world.write({ user: made.user.text, local: made.local.text, history });
    await rm(join(world.home, '.overgranted'), { recursive: true, force: true });

    const { changes } = await planOf(world);
    const everything = r.chance(0.3);
    const chosen = changes.flatMap((_, i) => (everything || r.chance(0.5) ? [i] : []));
    const picked = chosen.map((i) => changes[i] as (typeof changes)[number]);
    const result = await world.go(['fix'], [chosen.map((i) => i + 1).join(',')]);
    expect(result.code, `seed ${seed}: ${result.err}`).toBe(0);
    expect(result.out).not.toContain(FAKE_SECRET);

    for (const name of ['user', 'local'] as const) {
      const { text, head, tail, line } = made[name];
      const mine = picked.filter((change) => change.file === world.paths[name]);
      const after = await read(world.paths[name]);
      const expected = parse(text);
      const lists = expected.permissions;
      for (const { action, raw, add = [] } of mine) {
        seen.add(action);
        if (action !== 'deny') lists.allow = lists.allow.filter((rule: string) => rule !== raw);
        if (action === 'ask') lists.ask = [...new Set([...(lists.ask ?? []), raw])];
        if (action === 'deny') lists.deny = [...(lists.deny ?? []), ...add];
      }
      const at = `seed ${seed}, ${name}`;
      expect(parse(after), at).toEqual(expected);
      if (mine.length === 0) expect(after, at).toBe(text);
      expect(after.startsWith(head) && after.endsWith(tail), at).toBe(true);
      if (line === '\r\n') expect(after.replaceAll('\r\n', ''), at).not.toContain('\n');
      for (const rule of RULES) {
        const kept = !mine.some((change) => change.raw === JSON.parse(rule));
        if (kept && text.includes(rule)) expect(after, at).toContain(rule);
      }
    }

    const again = (await planOf(world)).changes;
    const key = ({ file, raw, action }: (typeof changes)[number]) => `${action} ${file} ${raw}`;
    const applied = new Set(picked.map(key));
    expect(
      again.filter((change) => applied.has(key(change))),
      `seed ${seed}`,
    ).toEqual([]);
    if (chosen.length === changes.length) expect(again, `seed ${seed}`).toEqual([]);

    if (chosen.length === 0) continue;
    expect((await world.go(['undo'], ['y'])).code).toBe(0);
    for (const name of ['user', 'local'] as const) {
      expect((await readFile(world.paths[name])).equals(Buffer.from(made[name].text))).toBe(true);
    }
  }
  expect(seen).toEqual(new Set(['remove', 'ask', 'deny']));
}, 30_000);

test('missing user settings: the file is created only if that change is chosen', async () => {
  const world = await createWorld();
  await world.write({
    history: [callLine('Read', { file_path: join(world.project, '.env') }, ago(2), world.project)],
  });
  const no = await world.go(['fix'], ['']);
  expect(no.out).toContain('This file will be created.');
  await expect(read(world.paths.user)).rejects.toThrow('ENOENT');
  expect((await world.go(['fix'], ['all'])).code).toBe(0);
  expect(parse(await read(world.paths.user))).toEqual({
    permissions: { deny: ['Read(//**/.env)'] },
  });
  expect((await world.go(['undo'], ['y'])).code).toBe(0);
  expect(await read(world.paths.user)).toBe('{}\n');
});

test('deny rules can be added to user settings without permissions', async () => {
  const text = '{\n  "model": "opus"\n}\n';
  const world = await createWorld();
  await world.write({
    user: text,
    history: [callLine('Read', { file_path: join(world.project, '.env') }, ago(2), world.project)],
  });
  expect((await world.go(['fix'], ['1'])).code).toBe(0);
  expect(parse(await read(world.paths.user)).permissions.deny).toContain('Read(//**/.env)');
  const { json } = await world.reports();
  expect(json.findings.flatMap((finding) => finding.denyRules)).toEqual([]);
  expect((await world.go(['fix'], ['1'])).out).toContain('There is nothing to change.');
  expect((await world.go(['undo'], ['y'])).code).toBe(0);
  expect(await read(world.paths.user)).toBe(text);
});

test('the numbers in the preview are in order from top to bottom', async () => {
  const world = await createWorld();
  await world.write({
    user: allow('Bash(rm *)'),
    local: allow('Bash(*)'),
    history: [callLine('Read', { file_path: join(world.project, '.env') }, ago(2), world.project)],
  });
  const { out } = await world.go(['fix'], ['']);
  const numbers = [...out.matchAll(/^ {2}(\d+)\. /gm)].map(([, number]) => Number(number));
  expect(numbers).toEqual([1, 2, 3]);
});

test('settings that change while the question is open are left alone', async () => {
  const world = await createWorld({ user: allow('Bash(*)') });
  const later = '{"permissions":{"allow":["Bash(*)","Bash(ls)"]}}';
  const ask = async () => {
    await writeFile(world.paths.user, later);
    return 'all';
  };
  const fix = await world.go(['fix'], [], { ask });
  expect(fix.code).toBe(1);
  expect(fix.err).toContain('Nothing was changed');
  expect(await read(world.paths.user)).toBe(later);
});

test('one rule in two files is changed in both', async () => {
  const world = await createWorld({ user: allow('Bash(rm *)'), local: allow('Bash(rm *)') });
  const fix = await world.go(['fix'], ['all']);
  expect(fix.out).toContain('Done. 2 changed');
  expect(parse(await read(world.paths.user))).toEqual(allow());
  expect(parse(await read(world.paths.local))).toEqual(allow());
});
