import { describe, expect, it } from 'vitest';
import { assess } from '../../src/assess/index.js';
import { findRisk } from '../../src/assess/risks.js';
import { sensitiveInCommand, sensitiveKind } from '../../src/assess/sensitive.js';
import type { Assessment, Collected, Matched, Rule, RuleUsage, ToolCall } from '../../src/types.js';
import { FAKE_SECRET } from '../fixtures/home.js';

type Entry = Partial<Rule> & {
  raw: string;
  count?: number;
  confidence?: RuleUsage['confidence'];
  since?: string;
};

const call = (tool: string, input: Record<string, unknown>): ToolCall => ({
  tool,
  input,
  at: '2026-12-02T10:00:00.000Z',
  project: '/work/shop',
});
const bash = (command: string) => call('Bash', { command });
const HARMLESS = bash('ls');

function run(entries: (Entry | string)[], calls = [HARMLESS], more: Partial<Collected> = {}) {
  const usage = entries.map((entry, i): RuleUsage => {
    const {
      count = 0,
      confidence = 'exact',
      since = '2026-12-01T00:00:00Z',
      ...rule
    } = typeof entry === 'string' ? { raw: entry } : entry;
    return {
      rule: { id: `r${i}`, decision: 'allow', scope: 'user', file: '/h/s.json', ...rule },
      count,
      confidence,
      ...(since && { since }),
    };
  });
  const collected: Collected = {
    rules: usage.map((u) => u.rule),
    calls,
    servers: [],
    history: {
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-31T00:00:00Z',
      files: 1,
      skippedLines: 0,
    },
    warnings: [],
    ...more,
  };
  const matched: Matched = { usage, serverUse: {} };
  const result = assess(collected, matched, new Date('2026-12-31T00:00:00Z'));
  const total = result.findings.reduce((sum, f) => sum + f.points, 0);
  expect(total).toBe(100 - result.score);
  return result;
}
const get = (result: Assessment, id: string) => result.findings.find((f) => f.id === id);

describe('grade', () => {
  it('is A with 100 points when nothing is wrong', () => {
    expect(run([])).toEqual({ score: 100, grade: 'A', findings: [] });
  });

  it.each([
    [1, 'A', 90],
    [2, 'B', 80],
    [3, 'C', 70],
    [4, 'C', 70],
  ])('%i unused risky rules give %s', (n, grade, score) => {
    const rules = Array.from({ length: n }, (_, i) => `Bash(rm -rf dir${i})`);
    expect(run(rules)).toMatchObject({ grade, score });
  });

  it('gives D and F', () => {
    expect(run([], [HARMLESS], { defaultMode: 'bypassPermissions' })).toMatchObject({
      grade: 'D',
      score: 60,
    });
    expect(run(['Bash(*)', `Bash(x --token ${FAKE_SECRET})`]).grade).toBe('F');
  });

  it('stops at 0 and the points still add up', () => {
    const result = run(
      [
        'Bash',
        `Bash(x --token ${FAKE_SECRET})`,
        ...['a', 'b', 'c'].map((d) => `Bash(rm ${d})`),
        ...Array.from({ length: 12 }, (_, i) => `Bash(ls ${i})`),
      ],
      [bash('cat .env'), bash('cat ~/.ssh/config'), bash('cat ~/.npmrc')],
      { defaultMode: 'bypassPermissions' },
    );
    expect(result).toMatchObject({ score: 0, grade: 'F' });
    const order = { high: 0, medium: 1, low: 2 };
    const sorted = result.findings.toSorted(
      (a, b) => order[a.severity] - order[b.severity] || b.points - a.points,
    );
    expect(result.findings).toEqual(sorted);
  });
});

describe('any command', () => {
  it.each(['Bash', 'Bash(*)', 'Bash(:*)', 'Bash( * )', 'PowerShell', 'PowerShell(*)'])(
    '%s in use costs 30 and suggests removing',
    (raw) => {
      const result = run([{ raw, count: 3 }]);
      expect(result.score).toBe(70);
      expect(get(result, 'any-command')).toMatchObject({ suggestion: 'remove', ruleIds: ['r0'] });
    },
  );

  it('is charged once for several rules', () => {
    const result = run([{ raw: 'Bash', count: 1 }, 'PowerShell(*)']);
    expect(result.score).toBe(70);
    expect(get(result, 'any-command-unused')).toMatchObject({ suggestion: 'remove', points: 0 });
  });
});

describe('secrets in rules', () => {
  const raw = `Bash(curl -H "Authorization: Bearer ${FAKE_SECRET}" https://a.test)`;

  it('are reported without showing the secret', () => {
    const result = run([{ raw, count: 2 }]);
    expect(result.score).toBe(75);
    expect(get(result, 'secret-in-rule')).toMatchObject({ suggestion: 'remove', severity: 'high' });
    expect(JSON.stringify(result)).not.toContain(FAKE_SECRET);
  });

  it('are reported next to a risk, but charged once', () => {
    const result = run([`Bash(rm --token ${FAKE_SECRET} *)`]);
    expect(result.score).toBe(75);
    expect(get(result, 'secret-in-rule')?.points).toBe(25);
    expect(get(result, 'risky-1')?.points).toBe(0);
    expect(get(result, 'risky-1')?.suggestion).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(FAKE_SECRET);
  });

  it('in a deny rule cost nothing and the rule is never removed', () => {
    const result = run([{ raw, decision: 'deny' }]);
    expect(result.score).toBe(100);
    expect(get(result, 'secret-in-guard-rule')).toMatchObject({ points: 0, ruleIds: ['r0'] });
    expect(get(result, 'secret-in-guard-rule')?.suggestion).toBeUndefined();
  });

  it('stay hidden when control characters split them', () => {
    const split = `${FAKE_SECRET.slice(0, 9)}\u0007${FAKE_SECRET.slice(9)}`;
    const result = run([`Bash(rm ${split})`]);
    expect(get(result, 'secret-in-rule')).toBeDefined();
    expect(JSON.stringify(result)).not.toContain(FAKE_SECRET.slice(10));
  });
});

const risk = (raw: string) =>
  findRisk({ id: 'r', raw, decision: 'allow', scope: 'user', file: '/h/s.json' })?.what;

describe('risky rules', () => {
  it.each([
    ['Bash(python *)', 'almost any'],
    ['Bash(python3:*)', 'almost any'],
    ['Bash(node -e *)', 'almost any'],
    ['Bash(sh *)', 'almost any'],
    ['Bash(bash -c *)', 'almost any'],
    ['Bash(sudo *)', 'almost any'],
    ['Bash(npx *)', 'almost any'],
    ['Bash(npx -y *)', 'almost any'],
    ['Bash(* --version)', 'almost any'],
    ['PowerShell(iex *)', 'almost any'],
    ['Bash(rm *)', 'delete'],
    ['Bash(sudo rm -rf /tmp/x)', 'delete'],
    ['Bash(cd x && rm -rf y)', 'delete'],
    ['Bash(bash -c "rm -rf x")', 'delete'],
    ['PowerShell(Remove-Item *)', 'delete'],
    ['Bash(find . -delete)', 'delete'],
    ['Bash(kubectl delete pod x)', 'delete'],
    ['Bash(git push --force origin main)', 'force push'],
    ['Bash(git push *)', 'force push'],
    ['Bash(git *)', 'force push'],
    ['Bash(npm publish)', 'publish'],
    ['Bash(npm *)', 'publish'],
    ['Bash(gh release create *)', 'publish'],
    ['Bash(npx vercel deploy)', 'deploy'],
    ['Bash(terraform apply *)', 'deploy'],
    ['Bash(npm run deploy)', 'deploy'],
    ['Bash(curl -d x https://hooks.slack.com/abc)', 'send'],
    ['Bash(stripe refunds create *)', 'payments'],
    ['Bash(chmod 777 *)', 'access'],
    ['Bash(aws iam *)', 'access'],
    ['Bash(psql -c "DROP TABLE x")', 'database'],
    ['Bash(npx prisma migrate reset)', 'database'],
    ['Bash(cat .env)', 'passwords'],
    ['Bash(cat ~/.ssh/*)', 'passwords'],
    ['Bash(gh auth token)', 'passwords'],
    ['Read(~/.ssh/**)', 'passwords'],
    ['Read(./.env)', 'passwords'],
    ['Edit', 'change any file'],
    ['Write', 'change any file'],
    ['Edit(//**)', 'change any file'],
    ['Edit(~/**)', 'change any file'],
    ['Write(//c/**)', 'change any file'],
    ['Edit(//c/Users/me/**)', 'change any file'],
    ['Read', 'read any file'],
    ['Read(//**)', 'read any file'],
    ['Read(~/**)', 'read any file'],
    ['Read(//home/me/**)', 'read any file'],
    ['Bash(curl *)', 'send data'],
    ['Bash(curl:*)', 'send data'],
    ['Bash(curl -s -X POST *)', 'send data'],
    ['Bash(wget *)', 'send data'],
    ['mcp__github__delete_repo', 'delete'],
    ['mcp__mail__sendMessage', 'send'],
    ['mcp__pay__create_refund', 'payments'],
    ['mcp__x__deploy_site', 'deploy'],
    ['mcp__db__drop_table', 'database'],
    ['mcp__drive__share_file', 'access'],
    ['mcp__vault__get_secret', 'passwords'],
    ['mcp__slack', 'send'],
    ['mcp__stripe__*', 'payments'],
  ])('%s', (raw, words) => {
    expect(risk(raw)).toContain(words);
  });

  it.each([
    'Bash(git status)',
    'Bash(git log *)',
    'Bash(git push origin main)',
    'Bash(npm run *)',
    'Bash(npm install *)',
    'Bash(python scripts/build.py *)',
    'Bash(python -m pytest *)',
    'Bash(npx prettier *)',
    'Bash(grep rm *)',
    'Bash(echo "rm -rf x")',
    'Bash(chmod +x run.sh)',
    'Bash(cat README.md)',
    'Bash(cat .env.example)',
    'Read(/src/**)',
    'Edit(**)',
    'Edit(*)',
    'Edit(/**)',
    'Edit(//c/work/shop/**)',
    'WebFetch',
    'WebSearch',
    'Bash(curl https://api.example.com/*)',
    'Bash(curl http://localhost:3000)',
    'WebFetch(domain:example.com)',
    'mcp__github__list_issues',
    'mcp__mail__search_emails',
    'mcp__vercel__list_deployments',
    'mcp__github',
  ])('%s is not risky', (raw) => {
    expect(risk(raw)).toBeUndefined();
  });

  it('cost 10 when unused, with the history length in the reason', () => {
    const finding = get(run(['Bash(rm *)']), 'risky-1');
    expect(finding).toMatchObject({ points: 10, suggestion: 'remove', severity: 'medium' });
    expect(finding?.reason).toContain('not used in the last 30 days');
  });

  it('cost half when used, and only broad ones are listed', () => {
    const result = run([
      { raw: 'Bash(rm *)', count: 2 },
      { raw: 'Bash(rm a.txt)', count: 2 },
    ]);
    expect(result.score).toBe(95);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ suggestion: 'remove', ruleIds: ['r0'], points: 5 });
  });

  it('are one finding when the same rule is in two files', () => {
    const result = run(['Bash(rm *)', { raw: 'Bash(rm *)', file: '/other.json' }]);
    expect(result.score).toBe(90);
    expect(result.findings[0]?.ruleIds).toEqual(['r0', 'r1']);
  });

  it.each([
    ['Bash(rm -rf x)', 'Bash(rm *)'],
    ['Bash(rm *)', 'Bash(rm:*)'],
    ['Bash(rm *)', 'Bash'],
    ['mcp__github__delete_repo', 'mcp__github'],
    ['mcp__github__delete_repo', 'mcp__github__delete_*'],
  ])('%s is not reported when %s asks or denies', (raw, guard) => {
    expect(run([raw, { raw: guard, decision: 'ask' }]).findings).toEqual([]);
    expect(run([raw, { raw: guard, decision: 'deny' }]).findings).toEqual([]);
  });

  it.each([
    ['Read', 'Read(~/**)'],
    ['Read', 'Read(//**)'],
    ['Edit(//**)', 'Edit(//c/Users/bob/**)'],
    ['Edit(//d/**)', 'Edit(//c/**)'],
    ['Edit(//c/**)', 'Edit(~/**)'],
    ['Edit(~/**)', 'Edit(//home/me/**)'],
    ['Edit(//c/Users/bob/**)', 'Edit(//c/Users/bo/**)'],
    ['Edit(//c/Users/bob/**)', 'Edit(//c/Users/*)'],
    ['Edit(//c/Users/../**)', 'Edit(//c/Users/**)'],
    ['Edit(//**)', 'Edit(**)'],
    ['Edit(//**)', 'Edit(//*.md)'],
    ['Edit', 'Read'],
    ['Edit', 'Edit(*)'],
    ['Read(//**)', 'Read(//**/.env)'],
  ])('allow %s is still reported when %s asks or denies', (raw, guard) => {
    for (const decision of ['ask', 'deny'] as const) {
      expect(run([raw, { raw: guard, decision }]).score).toBeLessThan(100);
    }
  });

  it.each([
    ['Read(~/**)', 'Read'],
    ['Edit', 'Edit'],
    ['Edit(~/**)', 'Edit(//**)'],
    ['Edit(//c/Users/bob/**)', 'Edit(//C:/users/**)'],
    ['Read(~/.ssh/**)', 'Read(~/.ssh/**)'],
    ['Read(~/.ssh/id_rsa)', 'Read(~/.ssh/**)'],
  ])('allow %s is covered when %s asks or denies', (raw, guard) => {
    for (const decision of ['ask', 'deny'] as const) {
      expect(run([raw, { raw: guard, decision }]).findings).toEqual([]);
    }
  });

  it('still count when an MCP guard only covers one parameter', () => {
    const guard: Entry = { raw: 'mcp__stripe__create_refund(currency:usd)', decision: 'deny' };
    expect(run(['mcp__stripe__create_refund', guard]).score).toBe(90);
  });

  it('still count when the deny rule is narrower or belongs to another project', () => {
    expect(run(['Bash(rm *)', { raw: 'Bash(rm -rf *)', decision: 'deny' }]).score).toBe(90);
    const other: Entry = {
      raw: 'Bash(rm *)',
      decision: 'deny',
      scope: 'project',
      file: '/b/.claude/s',
    };
    expect(run(['Bash(rm *)', other]).score).toBe(90);
  });
});

describe('sensitive files', () => {
  it.each([
    ['/work/shop/.env', 'env'],
    ['C:\\work\\.env.local', 'env'],
    ['.env.test', 'env'],
    ['prod.env', 'env'],
    ['/h/.ssh/id_ed25519', 'private-key'],
    ['/h/server.pem', 'private-key'],
    ['/h/.ssh/config', 'ssh'],
    ['/h/.aws/credentials', 'cloud'],
    ['/h/.npmrc', 'login'],
    ['/h/.netrc', 'login'],
    ['/h/.claude/.credentials.json', 'credential-store'],
  ])('%s is %s', (path, id) => {
    expect(sensitiveKind(path)?.id).toBe(id);
  });

  it.each([
    '.env.example',
    '.env.local.sample',
    'src/env.ts',
    '.env.d.ts',
    'next.env.js',
    'a.env.test.ts',
    'environment.md',
    '/h/.ssh/id_rsa.pub',
    '/h/.ssh/known_hosts',
    'fullchain.pem',
    'src/credentials.ts',
    'package.json',
  ])('%s is fine', (path) => {
    expect(sensitiveKind(path)).toBeUndefined();
  });

  it('finds reads inside commands', () => {
    const ids = (command: string) => sensitiveInCommand(command).map((k) => k.id);
    expect(ids('cd app && cat ".env" | grep KEY')).toEqual(['env']);
    expect(ids('grep KEY .env')).toEqual(['env']);
    expect(ids('node x.js < .env')).toEqual(['env']);
    expect(ids('Get-Content C:\\h\\.npmrc')).toEqual(['login']);
    expect(ids('echo .env')).toEqual([]);
    expect(ids('cat a.txt > .env')).toEqual([]);
    expect(ids('cat > a.sh <<EOF\ncat .env\nEOF')).toEqual([]);
    expect(ids("cat > a.sh <<-'EOF'\ncat .env\n\tEOF\ncat .npmrc")).toEqual(['login']);
    expect(ids('cat <<< x; cat .env')).toEqual(['env']);
    expect(ids('echo $((1<<b))\ncat .env')).toEqual(['env']);
    expect(ids('grep .env .gitignore')).toEqual([]);
    expect(ids('grep -r process.env')).toEqual([]);
  });

  it('cost 5 per kind, up to 15, without showing the path', () => {
    const one = run([], [call('Read', { file_path: '/work/client-x/.env' }), bash('cat .env')]);
    expect(one.score).toBe(95);
    expect(one.findings[0]?.title).toBe('Claude read an environment file (.env) 2 times');
    expect(one.findings[0]?.suggestion).toBeUndefined();
    expect(JSON.stringify(one)).not.toContain('client-x');
    const files = ['.env', '/h/.npmrc', '/h/.ssh/config', '/h/.aws/credentials'];
    expect(
      run(
        [],
        files.map((file_path) => call('Read', { file_path })),
      ).score,
    ).toBe(85);
  });

  it('name the project and dates, most recent first', () => {
    const read = (at: string, project: string, sessionStart?: string) => ({
      ...call('Read', { file_path: '.env' }),
      at,
      project,
      ...(sessionStart && { sessionStart }),
    });
    const result = run(
      [],
      [
        read('2026-12-01T10:00:00Z', 'c:\\work\\shop'),
        read('2026-12-05T10:00:00Z', 'C:\\work\\shop\\src', 'C:\\work\\shop'),
        read('2026-12-09T10:00:00Z', '/a/api'),
        read('bad', '/b/api'),
      ],
    );
    expect(get(result, 'sensitive-read-env')?.places).toEqual([
      {
        project: 'a/api',
        count: 1,
        from: '2026-12-09T10:00:00.000Z',
        to: '2026-12-09T10:00:00.000Z',
      },
      {
        project: 'shop',
        count: 2,
        from: '2026-12-01T10:00:00.000Z',
        to: '2026-12-05T10:00:00.000Z',
      },
      { project: 'b/api', count: 1 },
    ]);
  });

  it('ignores unexpected input', () => {
    expect(run([], [call('Read', { file_path: 5 }), call('Bash', {})]).score).toBe(100);
  });
});

describe('suggestions', () => {
  const first = (entries: Entry[]) => get(run(entries), 'risky-1');

  it('removes broad rules in use, because Claude then asks anyway', () => {
    const wide = { raw: 'Bash(git push *)', count: 2 };
    expect(first([wide])).toMatchObject({ suggestion: 'remove', points: 5 });
    expect(first([wide])?.reason).toContain('Claude asks first');
    const both = first([wide, { raw: 'Bash(git push origin dev)', count: 1 }]);
    expect(both).toMatchObject({ suggestion: 'remove', points: 5 });
    expect(both?.reason).toContain('narrower rules keep working');
    expect(first([{ raw: 'mcp__mail__send_message', count: 1 }])?.suggestion).toBe('remove');
  });

  it.each([
    'Read',
    'Read(//**)',
    'Read(~/**)',
    'Edit',
    'Edit(//**)',
    'Edit(~/**)',
    'Write',
    'Write(//c/**)',
  ])('never asks for %s', (raw) => {
    for (const more of [{ count: 3 }, { confidence: 'unsure' as const }]) {
      const finding = first([{ raw, ...more }]);
      expect(finding?.suggestion).toBe('remove');
      expect(finding?.reason).toContain('files outside the project');
      if (!raw.startsWith('Read')) expect(finding?.reason).toContain('asks before edits');
    }
    expect(get(run([raw], []), 'risky-1')?.suggestion).toBe('remove');
  });

  it('puts the reason for whole-disk reads in the right order', () => {
    expect(first([{ raw: 'Read', count: 1 }])?.reason).toMatch(
      /^This rule lets Claude read any file on this computer without asking, including ones with passwords and keys\./,
    );
  });

  it('asks only where removing would not make Claude ask', () => {
    expect(first([{ raw: 'Read(./.env*)', count: 1 }])?.suggestion).toBe('ask');
    expect(first([{ raw: 'Bash(cat .env*)', count: 1 }])?.suggestion).toBe('ask');
    expect(first([{ raw: 'Read(~/.ssh/**)', count: 1 }])?.suggestion).toBe('remove');
    const covered = [
      { raw: 'Bash(npm run deploy *)', count: 1 },
      { raw: 'Bash(npm run *)', count: 1 },
    ];
    expect(first(covered)?.suggestion).toBe('ask');
    const narrower = [
      { raw: 'Read(./.env*)', count: 1 },
      { raw: 'Read(./.env*)', count: 1 },
    ];
    expect(first(narrower)?.suggestion).toBe('ask');
  });

  it('ignores the same rule and rules of another project', () => {
    const at = (raw: string, project: string): Entry => ({
      raw,
      count: 1,
      scope: 'local',
      file: `/${project}/.claude/settings.local.json`,
    });
    const result = run([at('Bash(rm *)', 'a'), at('Bash(rm *)', 'b'), at('Bash(rm x)', 'c')]);
    expect(get(result, 'risky-1')?.reason).not.toContain('narrower');
  });
});

describe('unused rules', () => {
  it('use the shortest period of the group', () => {
    const result = run(['Bash(ls)', { raw: 'Bash(pwd)', since: '2026-12-21T00:00:00Z' }]);
    expect(result.findings[0]?.reason).toContain('not used in the last 10 days');
  });

  it('are not claimed when some history could not be read', () => {
    const history = { files: 1, skippedLines: 0, incomplete: true };
    expect(run(['Bash(ls)'], [HARMLESS], { history }).findings).toEqual([]);
  });

  it('are combined, 1 point each up to 10', () => {
    const rules = (n: number) => Array.from({ length: n }, (_, i) => `Bash(ls ${i})`);
    const three = run(rules(3));
    expect(three.score).toBe(97);
    expect(three.findings).toHaveLength(1);
    expect(three.findings[0]).toMatchObject({ ruleIds: ['r0', 'r1', 'r2'], suggestion: 'remove' });
    expect(run(rules(25)).score).toBe(90);
  });

  it('are never claimed when unsure, without history, or for deny and ask', () => {
    expect(run([{ raw: 'Bash(ls)', confidence: 'unsure' }]).findings).toEqual([]);
    expect(run(['Bash(ls)'], []).findings).toEqual([]);
    expect(run([{ raw: 'Bash(ls)', decision: 'deny' }]).findings).toEqual([]);
    expect(run([{ raw: 'Bash(rm x)', decision: 'ask' }]).findings).toEqual([]);
    for (const result of [
      run([{ raw: 'Bash(rm *)', confidence: 'unsure' }]),
      run(['Bash(rm *)', 'Bash(*)'], []),
    ]) {
      expect(result.findings.length).toBeGreaterThan(0);
      for (const f of result.findings) {
        expect(`${f.title} ${f.reason}`).not.toMatch(/not used|unused|never/);
      }
    }
  });

  it('copes with missing dates', () => {
    const result = run(['Bash(ls)', { raw: 'Bash(pwd)', since: '' }]);
    expect(result.findings[0]?.reason).toContain('not used in the available history');
  });
});

it('removes control characters and stays fast on a huge rule', () => {
  const start = performance.now();
  const result = run([
    `Bash(rm \u001b[31m${'push * '.repeat(20_000)})`,
    `Bash(${'('.repeat(50_000)})`,
  ]);
  expect(performance.now() - start).toBeLessThan(3000);
  expect(JSON.stringify(result)).not.toContain('u001b');
  for (const f of result.findings) expect(f.title.length).toBeLessThanOrEqual(160);
});

it.each([
  'a=1 ',
  'sudo ',
  '<<a\n',
  '(',
  "bash -c '",
  'git push ',
  '|grep a',
  'git -m a;',
  'echo a|sudo -u b ',
])(
  'stays fast on 200,000 repeats of %j',
  (piece) => {
    const command = piece.repeat(200_000);
    const start = performance.now();
    run([`Bash(${command})`], [bash(command)]);
    expect(performance.now() - start).toBeLessThan(4000);
  },
  20_000,
);
