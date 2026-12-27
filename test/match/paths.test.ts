import { describe, expect, it } from 'vitest';
import { bash, call, check, HOME, PROJECT, run, verdict } from './helpers.js';

const read = (file_path: string, project?: string) => call('Read', { file_path }, project);
const edit = (file_path: string, project?: string) => call('Edit', { file_path }, project);
const deny = { decision: 'deny' } as const;
const local = { scope: 'local' } as const;

describe('path rules', () => {
  it.each([
    ['Read(//home/sam/docs/**)', `${HOME}/docs/a/b.md`, 'used'],
    ['Read(//home/sam/docs/**)', `${HOME}/other/b.md`, 'unused'],
    ['Read(~/docs/*.pdf)', `${HOME}/docs/a.pdf`, 'used'],
    ['Read(~/docs/*.pdf)', `${HOME}/docs/sub/a.pdf`, 'unused'],
    ['Read(//**/.env)', '/srv/x/.env', 'used'],
    ['Read(.env)', `${PROJECT}/a/b/.env`, 'used'],
    ['Read(**/.env)', `${PROJECT}/a/b/.env`, 'used'],
    ['Read(./.env)', `${PROJECT}/.env`, 'used'],
    ['Read(./.env)', `${PROJECT}/env`, 'unused'],
    ['Read(*.env)', `${PROJECT}/x.env`, 'used'],
    ['Read(src/*)', `${PROJECT}/src/deep/a.ts`, 'used'],
    ['Read(src/a?.ts)', `${PROJECT}/src/ab.ts`, 'used'],
    ['Read(docs)', `${PROJECT}/docs/a.md`, 'used'],
    ['Read(build/)', `${PROJECT}/build/a.js`, 'used'],
    ['Read(./Finance (2024)/**)', `${PROJECT}/Finance (2024)/a.csv`, 'used'],
    ['Read(src/**)', 'src/a.ts', 'used'],
    ['Read(src/**)', `${PROJECT}/lib/../src/a.ts`, 'used'],
    // The session may have started elsewhere or added folders.
    ['Read(.env)', '/srv/other/.env', 'unsure'],
    ['Read(src/**)', `${PROJECT}/vendor/src/a.ts`, 'unsure'],
    // Case differs on a disk that may or may not care.
    ['Read(//srv/Docs/**)', '/srv/docs/a', 'unsure'],
  ])('%s on %s is %s', (rule, path, expected) => {
    expect(check(rule, read(path))).toBe(expected);
  });

  it('matches a single folder at any depth in deny rules only', () => {
    const nested = read(`${PROJECT}/vendor/src/a.ts`);
    expect(check('Read(src/**)', nested, deny)).toBe('used');
    expect(check('Read(src/lib/**)', read(`${PROJECT}/v/src/lib/a`), deny)).toBe('unsure');
  });

  it('anchors a leading slash at the settings source', () => {
    expect(check('Edit(/src/**)', edit(`${PROJECT}/src/a.ts`), local)).toBe('used');
    expect(check('Edit(/src/**)', edit(`${PROJECT}/lib/a.ts`), local)).toBe('unused');
    expect(check('Edit(/src/**)', edit(`${PROJECT}/pkg/src/a.ts`), local)).toBe('unsure');
    expect(check('Edit(/src/**)', edit(`${PROJECT}/src/a.ts`))).toBe('unused');
    expect(check('Edit(/notes/**)', edit(`${HOME}/.claude/notes/a.md`))).toBe('used');
    expect(check('Edit(/src/**)', edit('/x'), { scope: 'managed' })).toBe('unsure');
  });

  it('is unsure about home rules when the home folder is unknown', () => {
    expect(check('Read(~/docs/**)', read('/srv/a'), local)).toBe('unsure');
  });

  it('covers the documented tools', () => {
    const file = `${PROJECT}/src/a.ts`;
    const nb = call('NotebookEdit', { notebook_path: file });
    for (const one of [call('Write', { file_path: file }), nb]) {
      expect(check('Edit(src/**)', one)).toBe('used');
    }
    for (const tool of ['Grep', 'Glob']) {
      expect(check('Read(src/**)', call(tool, { pattern: 'x', path: 'src' }))).toBe('used');
      expect(check('Read(lib/**)', call(tool, { pattern: 'x' }))).toBe('unused');
      expect(check('Read(lib/**)', call(tool, { pattern: 'x' }), deny)).toBe('unsure');
    }
    expect(check('Read(src/**)', call('LSP', { filePath: file }))).toBe('used');
    expect(check('Read(src/**)', edit(file), deny)).toBe('used');
    expect(check('Read(src/**)', nb, deny)).toBe('unused');
    expect(check('Read(src/**)', edit(file))).toBe('unused');
    expect(check('Edit(src/**)', read(file))).toBe('used');
    expect(check('Edit(src/**)', read(file), deny)).toBe('unused');
  });

  it('does not count path forms that Claude Code ignores, nor call them unused', () => {
    expect(check('Write(src/**)', call('Write', { file_path: 'src/a' }))).toBe('unsure');
    expect(check('Write(src/**)', call('Write', { file_path: 'lib/a' }))).toBe('unused');
    expect(check('Write(*)', call('Write', { file_path: 'lib/a' }))).toBe('used');
    expect(check('Read', call('Grep', { pattern: 'x' }))).toBe('unsure');
  });

  it('treats every Windows spelling alike', () => {
    const setup = { scope: 'local', file: 'C:\\Work\\Shop\\.claude\\settings.local.json' } as const;
    const project = 'c:\\work\\shop';
    for (const path of [
      'C:\\Work\\Shop\\Src\\a.ts',
      'c:/work/shop/src/a.ts',
      '/c/Work/shop/src/a.ts',
    ]) {
      for (const rule of [
        'Edit(/src/**)',
        'Edit(//c/work/**)',
        'Edit(src/**)',
        'Edit(//C/**/a.ts)',
      ]) {
        expect(check(rule, edit(path, project), setup), `${rule} ${path}`).toBe('used');
      }
    }
    const user = { file: 'C:\\Users\\Sam\\.claude\\settings.json' };
    expect(check('Read(~/docs/**)', read('c:/users/sam/Docs/a', project), user)).toBe('used');
    expect(check('Read(C:\\Work\\**)', read('D:\\x', project), user)).toBe('unsure');
  });

  it('is unsure about patterns that are easy to misread', () => {
    for (const rule of ['Read([ab].ts)', 'Read(*.{ts,js})', 'Read(a\\*b)', 'Read(../x/**)']) {
      expect(check(rule, read('/srv/none')), rule).toBe('unsure');
    }
  });

  it('applies later negations from the same file', () => {
    const calls = [read(`${PROJECT}/sample.env`)];
    const carved = run(['Read(*.env)', 'Read(!sample.env)'], calls, deny).usage.map(verdict);
    expect(carved).toEqual(['unsure', 'unsure']);
    const first = run(['Read(!sample.env)', 'Read(*.env)'], calls, deny).usage.map(verdict);
    expect(first).toEqual(['unsure', 'used']);
  });

  it('sees files named in shell commands', () => {
    expect(check('Edit(out/**)', bash('ls > out/a.txt'))).toBe('used');
    expect(check('Read(in/**)', bash('sort < in/a.txt'))).toBe('used');
    expect(check('Read(~/.ssh/**)', bash('cat ~/.ssh/config'), deny)).toBe('unsure');
    expect(check('Read(~/.ssh/**)', bash('cat "$HOME/.ssh/config"'), deny)).toBe('unsure');
    expect(check('Read(~/.ssh/**)', bash('cd ~/.ssh && cat config'), deny)).toBe('unsure');
    expect(check('Read(~/.ssh/**)', bash('cat notes'), deny)).toBe('unused');
  });

  it('is unsure when a call has no path', () => {
    expect(check('Read(src/**)', call('Read', {}))).toBe('unsure');
  });
});
