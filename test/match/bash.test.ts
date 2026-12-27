import { describe, expect, it } from 'vitest';
import { parseBash } from '../../src/match/bash.js';
import { call, check } from './helpers.js';

const deny = { decision: 'deny' } as const;

describe('Bash rules', () => {
  // Rows from the tables in the official docs.
  it.each([
    ['Bash', 'anything at all', 'used'],
    ['Bash(*)', 'anything at all', 'used'],
    ['Bash(npm run build)', 'npm run build', 'used'],
    ['Bash(npm run build)', 'npm run build --watch', 'unused'],
    ['Bash(npm run *)', 'npm run test --watch', 'used'],
    ['Bash(npm run *)', 'npm run', 'used'],
    ['Bash(npm run *)', 'npm install', 'unused'],
    ['Bash(git log * main)', 'git log --oneline main', 'used'],
    ['Bash(git log * main)', 'git log main', 'unused'],
    ['Bash(git * main)', 'git push origin main', 'used'],
    ['Bash(git * main)', 'git log', 'unused'],
    ['Bash(* --version)', "bash -c 'echo hi' --version", 'used'],
    ['Bash(* --version)', 'node -v', 'unused'],
    ['Bash(ls *)', 'ls', 'used'],
    ['Bash(ls *)', 'lsof', 'unused'],
    ['Bash(ls*)', 'lsof', 'used'],
    ['Bash(ls:*)', 'ls -la', 'used'],
    ['Bash(ls:*)', 'ls', 'used'],
    ['Bash(ls:*)', 'lsof', 'unused'],
    ['Bash(git:* push)', 'git push', 'unused'],
    ['Bash(* --help *)', 'npm --help x', 'used'],
    ['Bash(* --help *)', 'npm --help', 'unused'],
    ['Bash(curl *)', '/usr/bin/curl https://example.com', 'unused'],
    ['Bash(rm *)', "sh -c 'rm -rf build'", 'unused'],
  ])('%s on `%s` is %s', (rule, command, expected) => {
    expect(check(rule, command)).toBe(expected);
  });

  it.each([
    ['git status && npm run build'],
    ['git status || npm run build'],
    ['git status; npm run build'],
    ['git status | npm run build'],
    ['git status |& npm run build'],
    ['sleep 1 & npm run build'],
    ['git status\nnpm run build'],
    ['git status &&\n  npm run build'],
    ['(cd app && npm run build)'],
    ['echo "$(npm run build)"'],
    ['echo `npm run build`'],
    ['diff <(npm run build) x'],
    ['for x in a b; do npm run build; done'],
    ['if npm run build; then echo ok; fi'],
    ['! npm run build'],
    ['{ npm run build; }'],
    ['[[ -f a && -f b ]] && npm run build'],
    ['npm run build 2>&1 | tail -5'],
    ['npm run build > out.txt 2> /dev/null'],
    ['npm run build &> out.txt'],
    ['npm run build # comment && x'],
    ['npm run \\\nbuild'],
    ["cat <<'EOF' > a.txt\nit's $(x)\nEOF\nnpm run build"],
    ['cat <<EOF\n$(npm run build)\nEOF'],
    ['cat <<-EOF | npm run build\n\tx\n\tEOF'],
    ["git commit -m \"$(cat <<'EOF'\nit's (done\nEOF\n)\" && npm run build"],
    ['while read x; do echo $x; done < <(npm run build)'],
    [`echo "\${A:-"b"}" >&2; npm run build;`],
    ['nohup npm run build'],
    ['timeout 30 npm run build'],
    ['timeout -k 5 --signal=KILL 30s npm run build'],
    ['time npm run build'],
    ['nice -n 5 npm run build'],
    ['stdbuf -oL npm run build'],
    ['command npm run build'],
    ['nohup nice timeout 5m npm run build'],
    ['NODE_ENV=test npm run build'],
    ['xargs npm run build'],
  ])('finds the part in `%s`', (command) => {
    expect(check('Bash(npm run build)', command)).toBe('used');
  });

  it.each([
    ['echo "a && npm run build"'],
    ["echo 'a; npm run build'"],
    ['echo a \\&\\& npm run build'],
    ['echo hi # npm run build'],
    ["cat <<'EOF'\nnpm run build\n$(npm run build)\nEOF"],
    ['command -v npm run build'],
    ['nocorrect npm run build'],
    ['npx npm run build'],
  ])('does not find it in `%s`', (command) => {
    expect(check('Bash(npm run build)', command)).toBe('unused');
  });

  it('treats xargs flags as documented', () => {
    expect(check('Bash(grep *)', 'ls | xargs grep x')).toBe('used');
    expect(check('Bash(grep *)', 'ls | xargs -n1 grep x')).toBe('unused');
    expect(check('Bash(grep *)', 'ls | xargs -n1 grep x', deny)).toBe('unsure');
  });

  it('skips any variable for deny rules, but only known-safe ones for allow rules', () => {
    expect(check('Bash(rm *)', 'FOO=bar rm -rf tmp', deny)).toBe('used');
    expect(check('Bash(rm *)', 'FOO=bar rm -rf tmp')).toBe('unsure');
  });

  it('is unsure when the command cannot be split', () => {
    for (const command of [
      'case $x in a) npm test;; esac',
      'npm test &&',
      "npm test 'open",
      'f() { npm test; }',
      'cat <<EOF\nnpm test',
      `npm test ${'x'.repeat(10_001)}`,
    ]) {
      expect(parseBash(command).safe, command).toBe(false);
      expect(check('Bash(npm test *)', command), command).toBe('unsure');
      expect(check('Bash(cargo *)', command), command).toBe('unused');
      expect(check('Bash', command), command).toBe('used');
    }
  });

  it('is unsure about forms the docs leave open', () => {
    expect(check('Bash(cd * && npm test)', 'cd app && npm test')).toBe('unsure');
    expect(check('Bash(timeout 30 npm test)', 'timeout 30 npm test')).toBe('unsure');
    expect(check('Bash(npm test)', 'npm  "test"')).toBe('unsure');
    expect(check('Bash(done)', 'for i in 1; do ls; done')).toBe('unsure');
    expect(check('Bash(echo \\(hi\\))', "echo '(hi)'")).toBe('unsure');
    expect(check('Bash(find *)', 'find . -delete')).toBe('unsure');
    expect(check('Bash(find *)', 'find . -delete', deny)).toBe('used');
    expect(check('Bash(find . -delete)', 'find . -delete')).toBe('used');
    expect(check('Bash()', 'ls')).toBe('unsure');
    expect(check('Bash(ls', 'pwd')).toBe('unsure');
  });

  it('covers Monitor commands', () => {
    expect(check('Bash(npm run *)', call('Monitor', { command: 'npm run dev' }))).toBe('used');
    expect(check('Bash', call('Monitor', { command: 'npm run dev' }))).toBe('unsure');
  });

  it('is unsure about path rules named in a command that cannot be split', () => {
    const command = 'case $x in a) ls > out/a.txt;; esac';
    expect(check('Edit(out/**)', command)).toBe('unsure');
    expect(check('Edit(lib/**)', command)).toBe('unused');
  });

  it('handles many wrappers quickly', () => {
    const started = performance.now();
    for (let i = 0; i < 20; i++) parseBash(`${'time '.repeat(1990)}ls ${i}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(check('Bash(ls *)', `${'time '.repeat(1990)}ls`)).toBe('unsure');
    expect(check('Bash(ls *)', `${'time '.repeat(15)}ls`)).toBe('used');
  });

  it('handles hostile rules and commands quickly', () => {
    const started = performance.now();
    check(`Bash(${'*a'.repeat(2000)}b)`, 'a'.repeat(9000));
    for (const part of ['nohup ', '$(', '"$(', '`', '((', '${', '<<a ', 'a=b ', '{ ', '> a ']) {
      check('Bash(ls *)', part.repeat(9000 / part.length));
      check('Bash(ls *)', part.repeat(200_000));
      check('PowerShell(ls *)', call('PowerShell', { command: part.repeat(1500) }));
    }
    expect(performance.now() - started).toBeLessThan(4000);
  });
});

describe('PowerShell rules', () => {
  const ps = (command: string) => call('PowerShell', { command });
  it.each([
    ['PowerShell', 'Get-Date', 'used'],
    ['PowerShell(*)', 'Get-Date', 'used'],
    ['PowerShell(Get-ChildItem *)', 'gci -Recurse', 'used'],
    ['PowerShell(Get-ChildItem *)', 'ls', 'used'],
    ['PowerShell(get-childitem:*)', 'Get-ChildItem C:\\x', 'used'],
    ['PowerShell(git commit *)', 'cd app; git commit -m "a; b"', 'used'],
    ['PowerShell(Select-Object *)', 'Get-Process | select -First 1', 'used'],
    ['PowerShell(git push)', 'git add . && git push 2>&1', 'used'],
    ['PowerShell(Remove-Item *)', 'Get-ChildItem | ForEach-Object { Remove-Item $_ }', 'unsure'],
    ['PowerShell(Get-Date)', '$x = Get-Date', 'unsure'],
    ['PowerShell(git *)', '& git status', 'unsure'],
    ['PowerShell(Get-Date)', 'Write-Output "Get-Date; Get-Date"', 'unused'],
    ['PowerShell(Get-Date *)', "Get-Date 'open", 'unsure'],
    ['PowerShell(Remove-Item *)', 'Get-ChildItem', 'unused'],
    ['Bash(git *)', 'git status', 'unused'],
    ['PowerShell(Get-ChildItem *)', `gci x; "${'a'.repeat(10_001)}"`, 'unsure'],
    ['PowerShell(dir *)', `gci x; "${'a'.repeat(10_001)}"`, 'unsure'],
    ['PowerShell(Get-ChildItem *)', "gci 'open", 'unsure'],
    ['PowerShell(Remove-Item *)', `gci x; "${'a'.repeat(10_001)}"`, 'unused'],
  ])('%s on `%s` is %s', (rule, command, expected) => {
    expect(check(rule, ps(command))).toBe(expected);
  });
});
