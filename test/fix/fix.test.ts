import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { userInfo } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DamagedError, sha256, show, swapFile, writeInPlace } from '../../src/fix/files.js';
import { applyFix, describePlan, planFix, planUndo, undo } from '../../src/fix/index.js';
import type { Assessment, Collected, Rule, Scope } from '../../src/types.js';
import { createFakeHome, FAKE_SECRET, type FakeHome } from '../fixtures/home.js';

// `when` fails the start of a write, `midway` fails after half of an in-place write.
const failing = vi.hoisted(() => ({
  when: (_target: string): boolean => false,
  midway: (): boolean => false,
  writes: [] as Buffer[],
  /** Every path the code or the tests touch. */
  paths: [] as string[],
}));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const fail = () => Object.assign(new Error('made up'), { code: 'EIO' });
  const changed = {
    ...real,
    rename: async (from: string, to: string) => {
      if (failing.when(to)) throw fail();
      return real.rename(from, to);
    },
    open: async (file: string, flags: string, mode?: number) => {
      if (flags === 'r+' && failing.when(file)) throw fail();
      const handle = await real.open(file, flags, mode);
      if (flags === 'r+') {
        const write = handle.write.bind(handle) as (...args: unknown[]) => Promise<unknown>;
        Object.assign(handle, {
          write: async (bytes: Buffer, from: number, length: number, at: number) => {
            failing.writes.push(bytes.subarray(from, from + length));
            if (!failing.midway()) return write(bytes, from, length, at);
            await write(bytes, from, length >> 1, at);
            throw fail();
          },
        });
      }
      return handle;
    },
  };
  const recorded = Object.entries(changed).map(([name, value]) => [
    name,
    typeof value !== 'function'
      ? value
      : (...args: unknown[]) => {
          const count = ['rename', 'link', 'symlink'].includes(name) ? 2 : 1;
          failing.paths.push(...args.slice(0, count).map(String));
          return (value as (...args: unknown[]) => unknown)(...args);
        },
  ]);
  return Object.fromEntries(recorded);
});

const SECRET_RULE = `Bash(curl -H "Authorization: Bearer ${FAKE_SECRET}" https://api.example.com)`;
const windows = process.platform === 'win32';

let fake: FakeHome;
let backupDir: string;
let user: string;
let local: string;

beforeEach(async () => {
  fake = await createFakeHome();
  backupDir = join(fake.home, '.overgranted', 'backups');
  user = join(fake.home, '.claude', 'settings.json');
  local = join(fake.project, '.claude', 'settings.local.json');
  failing.paths = [];
});
afterEach(async () => {
  failing.when = () => false;
  failing.midway = () => false;
  // The temporary folder can have a second name, such as /var and /private/var on macOS.
  const root = dirname(fake.home);
  const roots = [root, realpathSync.native(root)].map((path) => path + sep);
  const outside = failing.paths.filter((path) => !roots.some((own) => path.startsWith(own)));
  await rm(dirname(fake.home), { recursive: true, force: true });
  // The temporary folder is inside the real home folder on Windows.
  expect(outside).toEqual([]);
});

type Pick = [file: string, raw: string, action: 'remove' | 'ask', scope?: Scope];

function input(...picks: Pick[]): [Collected, Assessment] {
  const rules = picks.map(
    ([file, raw, , scope]): Rule => ({
      id: `${file}|${raw}`,
      raw,
      decision: 'allow',
      scope: scope ?? 'user',
      file,
    }),
  );
  const findings = picks.map(([file, raw, suggestion], i) => ({
    id: `f${i}`,
    severity: 'low' as const,
    title: 'Made-up finding',
    reason: 'It was not used.',
    points: 1,
    ruleIds: [`${file}|${raw}`],
    suggestion,
  }));
  return [
    { rules, calls: [], servers: [], history: { files: 0, skippedLines: 0 }, warnings: [] },
    { score: 0, grade: 'F', findings },
  ];
}
const plan = (...picks: Pick[]) => planFix(...input(...picks));
const permissions = async (file: string) =>
  JSON.parse((await readFile(file, 'utf8')).replace('\uFEFF', '')).permissions;
const messageOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no error',
    (error: Error) => error.message,
  );

describe('planFix', () => {
  it('changes nothing on disk and hashes each file', async () => {
    const before = await readFile(user);
    const result = await plan([user, 'Bash(npm run *)', 'ask']);
    expect(result.changes).toEqual([
      { file: user, raw: 'Bash(npm run *)', action: 'ask', reason: 'It was not used.' },
    ]);
    expect(result.hashes[user]).toMatch(/^[0-9a-f]{64}$/);
    expect(await readFile(user)).toEqual(before);
    expect(await readdir(fake.home)).not.toContain('.overgranted');
  });

  it('makes one change per rule and prefers remove', async () => {
    for (const order of [
      ['ask', 'remove'],
      ['remove', 'ask'],
    ] as const) {
      const result = await plan(
        [user, 'Bash(npm run *)', order[0]],
        [user, 'Bash(npm run *)', order[1]],
      );
      expect(result.changes.map((c) => c.action)).toEqual(['remove']);
    }
  });

  it('skips managed rules, even through a user path to the same file', async () => {
    const result = await plan(
      [user, 'Bash(npm run *)', 'remove', 'managed'],
      [user, 'Bash(git status)', 'remove'],
    );
    expect(result.changes).toEqual([]);
    expect(result.hashes).toEqual({});
    expect(result.skipped).toHaveLength(2);
    expect(result.skipped[0]?.reason).toContain('organization');
  });

  it('skips deny rules, missing rules, missing files, other files and unknown rules', async () => {
    const [collected, assessment] = input(
      [user, 'Read(./secrets/**)', 'remove'],
      [user, 'Bash(gone)', 'remove'],
      [join(fake.home, 'none', '.claude', 'settings.json'), 'a', 'remove'],
      [join(fake.home, '.claude.json'), 'b', 'remove'],
    );
    if (collected.rules[0]) collected.rules[0].decision = 'deny';
    assessment.findings.push({
      ...(assessment.findings[0] as Assessment['findings'][number]),
      ruleIds: [],
    });
    const result = await planFix(collected, assessment);
    expect(result.changes).toEqual([]);
    expect(result.skipped).toHaveLength(5);
  });

  it('skips a file it cannot edit safely and still plans the others', async () => {
    await writeFile(local, `{"permissions": {"allow": ["Bash(*)"],}} ${FAKE_SECRET}`);
    const result = await plan([local, 'Bash(*)', 'ask'], [user, 'Bash(git status)', 'ask']);
    expect(result.changes.map((c) => c.file)).toEqual([user]);
    expect(result.skipped[0]?.reason).toContain('not valid JSON');
    expect(JSON.stringify(result)).not.toContain(FAKE_SECRET);
  });

  it('skips network paths without opening them', async () => {
    const result = await plan(['//server/x/.claude/settings.json', 'a', 'remove']);
    expect(result.skipped[0]?.reason).toContain('network drive');
  });

  it('skips hard linked and read-only files', async () => {
    await link(user, join(fake.home, 'copy.json'));
    await chmod(local, 0o444);
    const result = await plan([user, 'Bash(git status)', 'ask'], [local, 'Bash(*)', 'ask']);
    await chmod(local, 0o644);
    expect(result.skipped[0]?.reason).toContain('hard linked');
    // An administrator on macOS or Linux can write read-only files.
    if (process.getuid?.() !== 0) expect(result.changes).toEqual([]);
  });
});

describe('describePlan', () => {
  it('groups by file, stays on one line per change and hides secrets', async () => {
    const result = await plan(
      [user, 'Bash(npm run *)', 'ask'],
      [local, SECRET_RULE, 'remove'],
      [user, 'Bash(git status)', 'remove'],
    );
    result.skipped.push({ raw: `x\n\u001b[31m${FAKE_SECRET}`, reason: 'No.' });
    const text = describePlan(result);
    expect(text).not.toContain(FAKE_SECRET);
    expect(text).not.toContain('\u001b');
    expect(text).toContain('Ask before allowing "Bash(npm run *)". It was not used.');
    expect(text).toContain('Remove "Bash(git status)"');
    expect(text.split('\n')).toHaveLength(9);
  });

  it('says when there is nothing to do', () => {
    expect(describePlan({ changes: [], hashes: {}, skipped: [] })).toBe(
      'There is nothing to change.',
    );
  });
});

describe('notes in the preview', () => {
  const shared = () => join(fake.project, '.claude', 'settings.json');

  it('says when a file is shared with the project', async () => {
    const line = 'This file is shared with everyone who uses the project.';
    const pick: Pick = [shared(), 'Edit(/src/**)', 'remove', 'project'];
    expect(describePlan(await plan(pick))).toContain(line);
    expect(describePlan(await plan([local, 'Bash(*)', 'remove', 'local']))).not.toContain(line);
    // The same file seen as both user and project settings is not shared.
    expect(describePlan(await plan(pick, [shared(), 'x', 'remove', 'user']))).not.toContain(line);
  });

  it('names the narrower rules that an ask rule also covers', async () => {
    await writeFile(user, '{"permissions":{"allow":["Bash(npm *)"]}}');
    const [collected, assessment] = input([user, 'Bash(npm *)', 'ask']);
    const other = (raw: string, scope: Scope, file: string): Rule => ({
      id: raw,
      raw,
      decision: 'allow',
      scope,
      file,
    });
    collected.rules.push(
      other('Bash(npm run build)', 'local', local),
      other(`Bash(npm x ${FAKE_SECRET})`, 'local', local),
      other('Bash(git status)', 'user', user),
    );
    const text = describePlan(await planFix(collected, assessment));
    expect(text).toContain('Claude will ask for these too: "Bash(npm run build)", "Bash(npm x ');
    expect(text).not.toContain('git status');
    expect(text).not.toContain(FAKE_SECRET);
  });

  it('does not repeat what the finding says about an any-command rule', async () => {
    const [collected, assessment] = input([local, 'Bash(*)', 'remove']);
    const line = '  1. Remove "Bash(*)". It was not used.';
    expect(describePlan(await planFix(collected, assessment)).split('\n')).toContain(line);
    collected.defaultMode = 'bypassPermissions';
    expect(describePlan(await planFix(collected, assessment))).toContain(
      `${line} Permission checks are turned off`,
    );
  });
});

describe('writing', () => {
  it.each([
    ['in place', writeInPlace],
    ['by rename', swapFile],
  ])('%s: handles longer and shorter content and refuses a changed file', async (_name, write) => {
    const file = join(fake.home, 'x.json');
    await writeFile(file, 'middle');
    for (const text of ['much longer than before', 'tiny']) {
      await write(file, Buffer.from(text), sha256(await readFile(file)));
      expect(await readFile(file, 'utf8')).toBe(text);
    }
    await expect(write(file, Buffer.from('no'), sha256(Buffer.from('old')))).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('tiny');
  });

  it('writes the content once, and the file is valid JSON after every step', async () => {
    const file = join(fake.home, 'x.json');
    const short = Buffer.from('{"a": 1}');
    const long = Buffer.from(JSON.stringify({ long: 'x'.repeat(500) }));
    const padding = '\n'.repeat(long.length - short.length);
    await writeFile(file, long);
    failing.writes = [];
    await writeInPlace(file, short, sha256(long));
    expect(failing.writes.map(String)).toEqual([short + padding]);
    expect(await readFile(file)).toEqual(short);

    failing.writes = [];
    await writeInPlace(file, long, sha256(short));
    expect(failing.writes.map(String)).toEqual([padding, String(long)]);
    expect(await readFile(file)).toEqual(long);
  });

  it('puts the old content back when an in-place write stops halfway', async () => {
    const file = join(fake.home, 'x.json');
    await writeFile(file, 'original content');
    const hash = sha256(await readFile(file));
    let calls = 0;
    failing.midway = () => ++calls === 1;
    await expect(writeInPlace(file, Buffer.from('something new'), hash)).rejects.toThrow('made up');
    expect(await readFile(file, 'utf8')).toBe('original content');
    failing.midway = () => true;
    await expect(writeInPlace(file, Buffer.from('something new'), hash)).rejects.toThrow(
      DamagedError,
    );
  });

  it.runIf(windows)('keeps the backup usable when a file is left incomplete', async () => {
    const before = await readFile(user);
    const made = await plan([user, 'Bash(git status)', 'remove']);
    failing.midway = () => true;
    expect(await messageOf(applyFix(made, { backupDir }))).toMatch(
      /could not be put back.*--force/,
    );
    failing.midway = () => false;
    await undo({ backupDir, force: true });
    expect(await readFile(user)).toEqual(before);
  });

  it.runIf(windows)('keeps custom Windows permissions through fix and undo', async () => {
    const icacls = (...args: string[]) =>
      execFileSync('icacls', [user, ...args], { encoding: 'utf8' });
    const inherited = icacls();
    // Guests (S-1-5-32-546) get read access, which no file has by default.
    icacls('/inheritance:r', '/grant:r', `${userInfo().username}:F`, '*S-1-5-32-546:R');
    const restricted = icacls();
    expect(restricted).not.toBe(inherited);
    await applyFix(await plan([user, 'Bash(git status)', 'remove']), { backupDir });
    expect(icacls()).toBe(restricted);
    await undo({ backupDir });
    expect(icacls()).toBe(restricted);
  });
});

describe('planUndo', () => {
  const fix = async (...picks: Pick[]) => applyFix(await plan(...picks), { backupDir });

  it('lists what undo does and changes nothing', async () => {
    const id = await fix([user, 'Bash(git status)', 'remove'], [local, 'Bash(*)', 'remove']);
    await writeFile(user, '{"mine": true}');
    const made = await planUndo({ backupDir });
    expect(made).toMatchObject({ id, canRestore: true });
    expect(made.text).toContain(`Will be restored\n  - ${show(local)}`);
    expect(made.text).toContain(`Will not be restored\n  - ${show(user)}`);
    expect(await readFile(user, 'utf8')).toBe('{"mine": true}');
    expect((await undo({ backupDir, id })).restored).toEqual([show(local)]);
  });

  it('cannot restore later edits without force, and says how', async () => {
    await fix([user, 'Bash(git status)', 'remove']);
    await writeFile(user, '{"mine": true}');
    const made = await planUndo({ backupDir });
    expect(made.canRestore).toBe(false);
    expect(made.text).toContain('lose those later edits, run: npx overgranted undo --force');
    const forced = await planUndo({ backupDir, force: true });
    expect(forced.canRestore).toBe(true);
    expect(forced.text).toContain('newer edits will be lost');
  });

  it('keeps the approved backup when another fix runs in the meantime', async () => {
    const first = await readFile(user);
    const id = await fix([user, 'Bash(git status)', 'remove']);
    const approved = await planUndo({ backupDir });
    await fix([local, 'Bash(*)', 'remove']);
    const later = await readFile(local);
    await undo({ backupDir, id: approved.id });
    expect(approved.id).toBe(id);
    expect(await readFile(user)).toEqual(first);
    expect(await readFile(local)).toEqual(later);
  });

  it('passes over a backup whose files are already original', async () => {
    const original = await readFile(user);
    const older = await fix([user, 'Bash(git status)', 'remove']);
    const between = await readFile(user);
    const newer = await fix([user, 'Bash(npm run *)', 'remove']);
    await writeFile(user, between);
    expect(await planUndo({ backupDir })).toMatchObject({ id: older, canRestore: true });
    await writeFile(user, original);
    const made = await planUndo({ backupDir, id: older });
    expect(made.canRestore).toBe(false);
    expect(made.text).toContain('Already has its original content');
    expect(made.text).not.toContain('--force');
    expect(newer > older).toBe(true);
  });

  it('fails when there is nothing to undo', async () => {
    await expect(planUndo({ backupDir })).rejects.toThrow('no fix to undo');
  });
});

describe('applyFix and undo', () => {
  it('changes only the planned rules, then restores every byte', async () => {
    const text =
      '\uFEFF{\r\n\t"model": "opus",\r\n\t"permissions": {\r\n\t\t"allow": [\r\n\t\t\t"a",\r\n\t\t\t"b",\r\n\t\t\t"a"\r\n\t\t],\r\n\t\t"deny": [ "c" ]\r\n\t}\r\n}';
    await writeFile(user, text);
    const before = [await readFile(user), await readFile(local)];
    await applyFix(
      await plan([user, 'a', 'ask'], [local, SECRET_RULE, 'remove'], [local, 'Bash(*)', 'ask']),
      { backupDir },
    );
    expect(await permissions(user)).toEqual({ allow: ['b'], ask: ['a'], deny: ['c'] });
    expect(await permissions(local)).toEqual({ allow: [], ask: ['Bash(*)'] });
    expect(await undo({ backupDir })).toEqual({
      restored: [user, local].map(show),
      changedSince: [],
    });
    expect([await readFile(user), await readFile(local)]).toEqual(before);
    for (const file of [user, local]) {
      expect((await readdir(dirname(file))).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    }
  });

  it('stops before any change if one file differs from the preview', async () => {
    const made = await plan([user, 'Bash(git status)', 'remove'], [local, SECRET_RULE, 'remove']);
    const first = await readFile(user);
    await writeFile(local, `${await readFile(local, 'utf8')} `);
    const message = await messageOf(applyFix(made, { backupDir }));
    expect(message).toContain('settings.local.json changed after the preview');
    expect(message).not.toContain(FAKE_SECRET);
    expect(await readFile(user)).toEqual(first);
    expect(await readdir(fake.home)).not.toContain('.overgranted');
  });

  it('puts earlier files back when a later one fails', async () => {
    const before = [await readFile(user), await readFile(local)];
    const made = await plan([user, 'Bash(git status)', 'remove'], [local, SECRET_RULE, 'remove']);
    failing.when = (target) => target.endsWith('settings.local.json');
    const message = await messageOf(applyFix(made, { backupDir }));
    expect(message).toContain('No changes were kept');
    expect(message).not.toContain(FAKE_SECRET);
    expect([await readFile(user), await readFile(local)]).toEqual(before);
    expect((await readdir(dirname(local))).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    await expect(undo({ backupDir })).rejects.toThrow('no fix to undo');
  });

  it('names the backup when putting a file back fails too', async () => {
    const before = await readFile(user);
    const made = await plan([user, 'Bash(git status)', 'remove'], [local, 'Bash(*)', 'remove']);
    let calls = 0;
    failing.when = () => ++calls > 1;
    const message = await messageOf(applyFix(made, { backupDir }));
    expect(message).toMatch(/could not be put back: .*settings\.json.*backup \d{4}-/);
    failing.when = () => false;
    expect((await undo({ backupDir })).restored).toEqual([show(user)]);
    expect(await readFile(user)).toEqual(before);
  });

  it('undoes several fixes, newest first', async () => {
    const versions = [await readFile(user)];
    const ids = [];
    for (const raw of ['Bash(git status)', 'Bash(npm run *)', 'mcp__github__delete_repo']) {
      ids.push(await applyFix(await plan([user, raw, 'remove']), { backupDir }));
      versions.push(await readFile(user));
    }
    expect(new Set(ids).size).toBe(3);
    expect([...ids].sort()).toEqual(ids);
    for (const expected of versions.slice(0, 3).reverse()) {
      await undo({ backupDir });
      expect(await readFile(user)).toEqual(expected);
    }
    await expect(undo({ backupDir })).rejects.toThrow('no fix to undo');
    await expect(undo({ backupDir, id: ids[0] })).rejects.toThrow('already undone');
  });

  it('does not overwrite later edits unless forced', async () => {
    const before = [await readFile(user), await readFile(local)];
    await applyFix(await plan([user, 'Bash(git status)', 'remove'], [local, 'Bash(*)', 'remove']), {
      backupDir,
    });
    await writeFile(user, '{"mine": true}');
    expect(await undo({ backupDir })).toEqual({
      restored: [local].map(show),
      changedSince: [user].map(show),
    });
    expect(await readFile(user, 'utf8')).toBe('{"mine": true}');
    expect(await undo({ backupDir, force: true })).toEqual({
      restored: [user].map(show),
      changedSince: [],
    });
    expect([await readFile(user), await readFile(local)]).toEqual(before);
  });

  it('brings back a deleted file only when forced', async () => {
    const before = await readFile(user);
    await applyFix(await plan([user, 'Bash(git status)', 'remove']), { backupDir });
    await rm(user);
    expect((await undo({ backupDir })).changedSince).toEqual([show(user)]);
    await undo({ backupDir, force: true });
    expect(await readFile(user)).toEqual(before);
  });

  it('refuses unsafe ids, damaged backups and paths that are not settings files', async () => {
    const id = await applyFix(await plan([user, 'Bash(git status)', 'remove']), { backupDir });
    const fixed = await readFile(user);
    await expect(undo({ backupDir, id: '../../x' })).rejects.toThrow('not a valid backup id');
    await expect(undo({ backupDir, id: '2020-01-01T00-00-00-000Z' })).rejects.toThrow('not found');

    const manifest = join(backupDir, id, 'manifest.json');
    const good = await readFile(manifest, 'utf8');
    const victim = join(fake.home, 'victim.txt');
    await writeFile(victim, 'keep');
    const evil = JSON.parse(good);
    evil.files[0].file = evil.files[0].real = victim;
    for (const bad of ['{', 'null', '{"version":1,"files":[null]}', JSON.stringify(evil)]) {
      await writeFile(manifest, bad);
      await expect(undo({ backupDir, force: true })).rejects.toThrow('damaged');
    }
    for (const share of [
      '\\\\server\\x\\.claude\\settings.json',
      '//server/x/.claude/settings.json',
      '\\\\?\\UNC\\server\\x\\.claude\\settings.json',
    ]) {
      for (const part of ['file', 'real']) {
        const remote = JSON.parse(good);
        remote.files[0][part] = share;
        await writeFile(manifest, JSON.stringify(remote));
        await expect(undo({ backupDir, force: true })).rejects.toThrow('damaged');
        await expect(planUndo({ backupDir })).rejects.toThrow('damaged');
      }
    }
    // A real path that does not match the listed one is not followed.
    evil.files[0].file = user;
    await writeFile(manifest, JSON.stringify(evil));
    expect((await undo({ backupDir, force: true })).restored).toEqual([]);
    expect(await readFile(victim, 'utf8')).toBe('keep');

    await writeFile(manifest, good);
    await writeFile(join(backupDir, id, '0.bak'), 'tampered');
    await expect(undo({ backupDir })).rejects.toThrow('damaged');
    expect(await readFile(user)).toEqual(fixed);
  });

  it('rejects a hand-made plan that is not valid', async () => {
    await expect(applyFix({ changes: [], hashes: {}, skipped: [] }, { backupDir })).rejects.toThrow(
      'nothing to change',
    );
    const made = await plan([user, 'Bash(git status)', 'remove']);
    (made.changes[0] as { action: string }).action = 'allow';
    await expect(applyFix(made, { backupDir })).rejects.toThrow('Nothing was changed');
  });

  it('follows a symbolic link instead of replacing it', async (context) => {
    const target = join(fake.home, 'dotfiles', 'claude.json');
    await mkdir(dirname(target));
    const before = await readFile(user);
    await writeFile(target, before);
    await rm(user);
    try {
      await symlink(target, user);
    } catch {
      return context.skip('this system does not allow symbolic links');
    }
    await applyFix(await plan([user, 'Bash(git status)', 'remove']), { backupDir });
    expect((await lstat(user)).isSymbolicLink()).toBe(true);
    expect((await permissions(target)).allow).not.toContain('Bash(git status)');
    await undo({ backupDir });
    expect((await lstat(user)).isSymbolicLink()).toBe(true);
    expect(await readFile(target)).toEqual(before);
  });

  it('works through a linked .claude folder and never follows a redirected one', async () => {
    const folder = dirname(local);
    const target = join(fake.home, 'dotfiles');
    const other = join(fake.home, 'other');
    const before = await readFile(local);
    for (const place of [target, other]) {
      await mkdir(place);
      await writeFile(join(place, 'settings.local.json'), before);
    }
    await rm(folder, { recursive: true });
    await symlink(target, folder, 'junction');
    await applyFix(await plan([local, 'Bash(*)', 'remove']), { backupDir });
    expect(await readFile(join(target, 'settings.local.json'))).not.toEqual(before);

    await rm(folder);
    await symlink(other, folder, 'junction');
    await writeFile(join(other, 'settings.local.json'), 'other');
    expect((await undo({ backupDir, force: true })).changedSince).toEqual([show(local)]);
    expect(await readFile(join(other, 'settings.local.json'), 'utf8')).toBe('other');

    await rm(folder);
    await symlink(target, folder, 'junction');
    expect((await undo({ backupDir })).restored).toEqual([show(local)]);
    expect(await readFile(join(target, 'settings.local.json'))).toEqual(before);
  });

  it.skipIf(windows)('keeps the file mode and makes backups private', async () => {
    await chmod(user, 0o640);
    const id = await applyFix(await plan([user, 'Bash(git status)', 'remove']), { backupDir });
    const mode = async (file: string) => (await stat(file)).mode & 0o777;
    expect(await mode(user)).toBe(0o640);
    expect(await mode(join(backupDir, id))).toBe(0o700);
    expect(await mode(join(backupDir, id, '0.bak'))).toBe(0o600);
    expect(await mode(join(backupDir, id, 'manifest.json'))).toBe(0o600);
  });
});
