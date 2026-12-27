import { describe, expect, it } from 'vitest';
import { match } from '../../src/match/index.js';
import { bash, call, check, filler, HOME, NOW, PROJECT, run, runOnly, verdict } from './helpers.js';

const deny = { decision: 'deny' } as const;
const mcp = (tool: string, input = {}) => call(tool, input);
const fetchUrl = (url: string) => call('WebFetch', { url });

describe('tool names', () => {
  it.each([
    ['WebSearch', 'WebSearch', 'allow', 'used'],
    ['WebSearch', 'WebFetch', 'allow', 'unused'],
    ['Task', 'Agent', 'allow', 'used'],
    ['Agent', 'Task', 'allow', 'used'],
    ['*', 'Read', 'deny', 'used'],
    ['*', 'Read', 'allow', 'unsure'],
    ['Stop Task', 'TaskStop', 'deny', 'unsure'],
    ['bash', 'Bash', 'allow', 'unsure'],
    ['Cd(~/code/**)', 'Read', 'allow', 'unsure'],
    ['Bash', 'mcp__workspace__bash', 'deny', 'used'],
    ['Bash', 'mcp__workspace__bash', 'allow', 'unused'],
  ] as const)('%s on %s in %s is %s', (rule, tool, decision, expected) => {
    expect(check(rule, call(tool, { file_path: '/x' }), { decision })).toBe(expected);
  });
});

describe('MCP rules', () => {
  it.each([
    ['mcp__github', 'mcp__github__get_issue', 'allow', 'used'],
    ['mcp__github__*', 'mcp__github__get_issue', 'allow', 'used'],
    ['mcp__github__get_*', 'mcp__github__get_issue', 'allow', 'used'],
    ['mcp__github__get_issue', 'mcp__github__get_issue', 'allow', 'used'],
    ['mcp__github__get_issue', 'mcp__github__get_issues', 'allow', 'unused'],
    ['mcp__git', 'mcp__github__get_issue', 'allow', 'unused'],
    ['mcp__*', 'mcp__github__get_issue', 'deny', 'used'],
    ['mcp__*', 'mcp__github__get_issue', 'allow', 'unsure'],
    ['mcp__*__get_issue', 'mcp__github__get_issue', 'deny', 'used'],
    ['mcp__reports', 'mcp__reports__v2__run', 'allow', 'unsure'],
    ['mcp__reports', 'mcp__reports__v2__run', 'deny', 'used'],
    ['mcp__reports__v2__*', 'mcp__reports__v2__run', 'allow', 'used'],
    ['mcp__my.server__*', 'mcp__my_server__run', 'allow', 'unsure'],
    ['mcp__github__get_issue(id:1)', 'mcp__github__get_issue', 'allow', 'unsure'],
  ] as const)('%s on %s in %s is %s', (rule, tool, decision, expected) => {
    expect(check(rule, mcp(tool), { decision, servers: ['reports__v2'] })).toBe(expected);
  });

  it('matches parameters in deny rules', () => {
    const rule = 'mcp__github__pr(repo:acme*)';
    expect(check(rule, mcp('mcp__github__pr', { Repo: 'ACME-x' }), deny)).toBe('used');
    expect(check(rule, mcp('mcp__github__pr', { repo: ['b', 'acme'] }), deny)).toBe('used');
    expect(check(rule, mcp('mcp__github__pr', { repo: { a: 1 } }), deny)).toBe('used');
    expect(check(rule, mcp('mcp__github__pr', { repo: 'other' }), deny)).toBe('unused');
  });

  it('counts calls per server, including zeros and changed names', () => {
    const calls = [
      mcp('mcp__my_server__a'),
      mcp('mcp__my_server__b'),
      mcp('mcp__github__x'),
      call('ReadMcpResourceTool', { server: 'docs', uri: 'x' }),
    ];
    const { serverUse } = run([], calls, {
      servers: ['my.server', 'github', 'docs', 'idle', '__proto__'],
    });
    expect(Object.entries(serverUse)).toEqual([
      ['my.server', 2],
      ['github', 1],
      ['docs', 1],
      ['idle', 0],
      ['__proto__', 0],
    ]);
  });
});

describe('WebFetch rules', () => {
  it.each([
    ['example.com', 'https://Example.com./a', 'used'],
    ['example.com', 'https://api.example.com', 'unused'],
    ['*.example.com', 'https://a.b.example.com', 'used'],
    ['*.example.com', 'https://example.com', 'unused'],
    ['*', 'http://localhost:3000', 'used'],
    ['example.*', 'https://example.org', 'used'],
    ['example.*', 'https://example.evil.com', 'unused'],
    ['example.com', 'not a url', 'unsure'],
    ['example.com/path', 'https://other.org', 'unsure'],
  ])('domain:%s on %s is %s', (domain, url, expected) => {
    expect(check(`WebFetch(domain:${domain})`, fetchUrl(url))).toBe(expected);
  });

  it('is unsure when a shell command names the domain, because of the sandbox', () => {
    expect(check('WebFetch(domain:example.com)', 'curl https://example.com/x')).toBe('unsure');
    expect(check('WebFetch(domain:example.com)', 'curl https://example.org/x')).toBe('unused');
  });
});

describe('Agent, Skill and parameter rules', () => {
  const agent = (input: Record<string, unknown>) => call('Agent', input);
  it.each([
    ['Agent(Explore)', { subagent_type: 'Explore' }, 'used'],
    ['Task(Explore)', { subagent_type: 'Explore' }, 'used'],
    ['Agent(Explore)', { subagent_type: 'Plan' }, 'unused'],
    ['Agent(reviewer)', { subagent_type: 'team:reviewer' }, 'unsure'],
    ['Agent(general-purpose)', {}, 'unsure'],
    ['Agent(model:opus)', { model: 'opus' }, 'used'],
    ['Agent(model:*)', {}, 'unused'],
    ['Agent(isolation : *)', { isolation: 'worktree' }, 'used'],
  ])('%s on %j is %s', (rule, input, expected) => {
    expect(check(rule, agent(input), deny)).toBe(expected);
  });

  it('supports parameters on other tools, except the main one', () => {
    const background = call('Bash', { command: 'ls', run_in_background: true });
    expect(check('Bash(run_in_background:true)', background, deny)).toBe('used');
    expect(check('Bash(run_in_background:true)', background)).toBe('unsure');
    expect(check('Bash(command:rm *)', 'ls', deny)).toBe('unsure');
  });

  it.each([
    ['Skill(commit)', { skill: 'commit' }, 'allow', 'used'],
    ['Skill(review-pr *)', { skill: 'review-pr', args: '12' }, 'allow', 'used'],
    ['Skill(review-pr *)', { skill: 'review-pr' }, 'allow', 'used'],
    ['Skill(tools *)', { skill: 'tools:pdf' }, 'allow', 'used'],
    ['Skill(tool *)', { skill: 'tools:pdf' }, 'allow', 'unused'],
    ['Skill(deploy)', { skill: 'apps/web:deploy' }, 'deny', 'used'],
    ['Skill(deploy)', { skill: 'apps/web:deploy' }, 'allow', 'unsure'],
    ['Skill(mcp__docs__*)', { skill: 'mcp__docs__x' }, 'allow', 'used'],
    ['Skill(commit)', { skill: 'deploy' }, 'allow', 'unused'],
  ] as const)('%s on %j in %s is %s', (rule, input, decision, expected) => {
    expect(check(rule, call('Skill', input), { decision })).toBe(expected);
  });
});

describe('scope and counting', () => {
  it('keeps order, counts every matching rule and finds the latest time', () => {
    const at = (command: string, day: string) => ({ ...bash(command), at: day });
    const calls = [
      at('npm test && npm test', '2026-12-05T00:00:00Z'),
      at('npm test', '2026-12-09T00:00:00Z'),
      at('npm run x', '2026-12-07T00:00:00Z'),
    ];
    const { usage } = run(['Bash(npm test)', 'Bash(npm *)', 'Bash(ls)'], calls);
    expect(usage.map((u) => [u.rule.id, u.count, u.lastUsed, u.confidence])).toEqual([
      ['r0', 2, '2026-12-09T00:00:00Z', 'exact'],
      ['r1', 3, '2026-12-09T00:00:00Z', 'exact'],
      ['r2', 0, undefined, 'exact'],
    ]);
  });

  it('limits project and local rules to their folder', () => {
    const inside = call('Bash', { command: 'ls' }, `${PROJECT}/app`);
    const beside = call('Bash', { command: 'ls' }, `${PROJECT}-old`);
    for (const scope of ['project', 'local'] as const) {
      expect(run(['Bash(ls)'], [inside, beside], { scope }).usage[0]?.count).toBe(1);
      // No calls from that project, so no evidence.
      expect(check('Bash(ls)', beside, { scope })).toBe('unsure');
    }
    for (const scope of ['user', 'managed'] as const) {
      expect(run(['Bash(ls)'], [inside, beside], { scope }).usage[0]?.count).toBe(2);
    }
  });

  it('applies project rules by session start or current folder', () => {
    const moved = { ...call('Bash', { command: 'ls' }, '/srv/tmp'), sessionStart: PROJECT };
    const entered = { ...call('Bash', { command: 'ls' }), sessionStart: '/srv' };
    for (const one of [moved, entered]) {
      expect(run(['Bash(ls)'], [one], { scope: 'local' }).usage[0]?.count).toBe(1);
    }
    // Relative paths still follow the current folder.
    const read = { ...call('Read', { file_path: 'a.ts' }, '/srv/tmp'), sessionStart: PROJECT };
    expect(check('Read(//srv/tmp/a.ts)', read, { scope: 'local' })).toBe('used');
  });

  it('is unsure when only a call outside the project would match', () => {
    const tree = '/srv/shop-worktree';
    const cases = [
      ['Bash(ls)', call('Bash', { command: 'ls' }, tree)],
      ['Edit(/src/**)', call('Edit', { file_path: `${tree}/src/a.ts` }, tree)],
      ['Edit(/**)', call('Edit', { file_path: `${tree}/src/a.ts` }, tree)],
      ['mcp__github', mcp('mcp__github__x')],
    ] as const;
    for (const [rule, one] of cases) {
      const calls = [...filler(), { ...one, project: tree }];
      const [found] = runOnly([rule], calls, { scope: 'local' }).usage;
      expect(found, rule).toMatchObject({ count: 0, confidence: 'unsure' });
      const [other] = runOnly(['Bash(pwd)'], calls, { scope: 'local' }).usage;
      expect(other).toMatchObject({ count: 0, confidence: 'exact' });
    }
    const both = [...filler(), bash('ls'), call('Bash', { command: 'ls' }, tree)];
    const [used] = runOnly(['Bash(ls)'], both, { scope: 'local' }).usage;
    expect(used).toMatchObject({ count: 1, confidence: 'exact' });
  });

  it('is unsure about unmatched rules when history is incomplete', () => {
    const { usage } = run(['Bash(ls)', 'Bash(pwd)'], [bash('ls')], { incomplete: true });
    expect(usage.map((u) => u.confidence)).toEqual(['exact', 'unsure']);
  });

  it('needs 20 calls over 7 days in scope before calling a rule unused', () => {
    const verdictOf = (calls: ReturnType<typeof filler>) =>
      runOnly(['Bash(ls)'], calls, { scope: 'local' }).usage.map(verdict)[0];
    const edge = '2026-12-13T00:00:00.000Z';
    expect(verdictOf(filler(PROJECT, 20, edge))).toBe('unused');
    expect(verdictOf(filler(PROJECT, 19, edge))).toBe('unsure');
    expect(verdictOf(filler(PROJECT, 20, '2026-12-13T00:00:00.001Z'))).toBe('unsure');
    expect(verdictOf(filler(PROJECT, 20, 'not a date'))).toBe('unsure');
    expect(verdictOf([...filler('/srv/other'), ...filler(PROJECT, 5)])).toBe('unsure');
  });

  it('reports the oldest dated call in scope for each rule', () => {
    const calls = [
      ...filler(PROJECT, 1, 'not a date'),
      ...filler(PROJECT, 1, '2026-12-03T00:00:00Z'),
      ...filler(PROJECT, 1, '2026-12-02T00:00:00Z'),
      ...filler('/srv/other', 1, '2026-10-01T00:00:00Z'),
    ];
    const since = (scope: 'user' | 'local') =>
      runOnly(['Bash(ls)'], calls, { scope }).usage[0]?.since;
    expect(since('local')).toBe('2026-12-02T00:00:00Z');
    expect(since('user')).toBe('2026-10-01T00:00:00Z');
    expect(runOnly(['Bash(ls)'], []).usage[0]).not.toHaveProperty('since');
  });

  it('claims nothing without history', () => {
    expect(run(['Bash(ls)'], []).usage.map(verdict)).toEqual(['unsure']);
  });

  it('survives odd input', () => {
    const calls = [
      call('Bash', { command: 5 }),
      call('Skill', {}),
      call('WebFetch', {}),
      call('constructor', {}),
      call('__proto__', { file_path: null }, ''),
    ];
    const rules = ['', '(', ')', '()', '*', '(x)', 'Read(', 'mcp__', 'mcp____x', 'Agent(,)'];
    const { usage } = run([...rules, 'constructor(a)', 'Read(!)', 'Bash(\\)'], calls);
    for (const item of usage) expect(verdict(item), item.rule.raw).not.toBe('unused');
  });

  it('matches the shared example', () => {
    const file = `${HOME}/.claude/settings.json`;
    const rule = (id: string, raw: string) =>
      ({ id, raw, decision: 'allow', scope: 'user', file }) as const;
    const result = match(
      {
        rules: [
          rule('a', 'Bash(git status)'),
          rule('b', 'Bash(npm run *)'),
          rule('c', 'mcp__github__delete_repo'),
          rule('d', 'WebFetch(domain:example.com)'),
        ],
        calls: [bash('git status && npm run build'), mcp('mcp__github__list_issues'), ...filler()],
        servers: [{ name: 'github', scope: 'user', file: `${HOME}/.claude.json` }],
        history: { files: 1, skippedLines: 0 },
        warnings: [],
      },
      NOW,
    );
    expect(result.usage.map(verdict)).toEqual(['used', 'used', 'unused', 'unused']);
    expect(result.serverUse).toEqual({ github: 1 });
  });
});
