import type {
  Assessment,
  Collected,
  Finding,
  Matched,
  Rule,
  RuleUsage,
  Scope,
} from '../../src/types.js';

export interface Sample {
  collected: Collected;
  matched: Matched;
  assessment: Assessment;
}

const FILES: Record<Scope, string> = {
  user: 'C:\\Users\\sample\\.claude\\settings.json',
  project: 'C:\\Users\\sample\\work\\acorn-shop\\.claude\\settings.json',
  local: 'C:\\Users\\sample\\work\\acorn-shop\\.claude\\settings.local.json',
  managed: 'C:\\ProgramData\\ClaudeCode\\managed-settings.json',
};

export function rule(raw: string, more: Partial<Rule> = {}): Rule {
  const scope = more.scope ?? 'user';
  return { id: `${scope}:${raw}`, raw, decision: 'allow', scope, file: FILES[scope], ...more };
}

export const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** Made-up report data. Every part can be replaced. */
export function sample(
  usage: RuleUsage[],
  findings: Finding[] = [],
  collected: Partial<Collected> = {},
  serverUse: Record<string, number> = {},
  score = 100 - findings.reduce((sum, finding) => sum + finding.points, 0),
): Sample {
  const grade = score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';
  return {
    collected: {
      rules: usage.map((entry) => entry.rule),
      calls: [{ tool: 'Bash', input: { command: 'npm test' }, at: daysAgo(1), project: '/work' }],
      servers: [],
      history: { from: daysAgo(29.5), to: daysAgo(0), files: 12, skippedLines: 0 },
      warnings: [],
      ...collected,
    },
    matched: { usage, serverUse },
    assessment: { score, grade, findings },
  };
}

export function used(target: Rule, count: number): RuleUsage {
  return {
    rule: target,
    count,
    confidence: 'exact',
    ...(count > 0 ? { lastUsed: daysAgo(2) } : {}),
  };
}

export function unsure(target: Rule): RuleUsage {
  return { rule: target, count: 0, confidence: 'unsure' };
}

/** A typical risky setup with long rules, servers, warnings and a managed rule. */
export function busy(): Sample {
  const any = rule('Bash(*)', { scope: 'local' });
  const long = rule(
    `Bash(docker run --rm -v /var/run/docker.sock:/var/run/docker.sock registry.example.com/${'very-long-image-name-'.repeat(8)}latest *)`,
  );
  const remove = rule('mcp__github__delete_repo');
  const managed = rule('Bash(ssh *)', { scope: 'managed' });
  const env = rule('Read(**/.env)', { scope: 'project' });
  const small = Array.from({ length: 9 }, (_, i) => rule(`WebFetch(domain:docs${i}.example.com)`));
  return sample(
    [
      used(any, 212),
      used(long, 0),
      used(remove, 0),
      used(managed, 0),
      used(env, 3),
      ...small.map((entry) => used(entry, 0)),
      unsure(rule('Bash(npm run *)')),
      used(rule('Bash(git push *)', { decision: 'ask' }), 4),
      used(rule('Read(./secrets/**)', { decision: 'deny' }), 0),
    ],
    [
      {
        id: 'unused',
        severity: 'low',
        title: 'Rules you may not need',
        reason: 'These rules were not used in the last 30 days.',
        points: 9,
        ruleIds: small.map((entry) => entry.id),
        suggestion: 'remove',
      },
      {
        id: 'any-command',
        severity: 'high',
        title: 'Any command is allowed',
        reason:
          'Claude can run every shell command without asking you, including ones that delete files.',
        points: 30,
        ruleIds: [any.id],
        suggestion: 'remove',
      },
      {
        id: `risky-unused:${long.id}`,
        severity: 'medium',
        title: 'Risky permission not used',
        reason: 'Docker access can control the whole computer.',
        points: 10,
        ruleIds: [long.id],
        suggestion: 'remove',
      },
      {
        id: 'risky-unused-2',
        severity: 'medium',
        title: 'Risky permission not used',
        reason: 'This tool can delete a GitHub repository.',
        points: 10,
        ruleIds: [remove.id],
        suggestion: 'remove',
      },
      {
        id: 'risky-unused-3',
        severity: 'medium',
        title: 'Risky permission not used',
        reason: 'SSH can change other computers.',
        points: 10,
        ruleIds: [managed.id],
        suggestion: 'remove',
      },
    ],
    {
      servers: [
        { name: 'github', scope: 'user', file: 'C:\\Users\\sample\\.claude.json' },
        {
          name: 'github',
          scope: 'project',
          file: 'C:\\Users\\sample\\work\\acorn-shop\\.mcp.json',
        },
        { name: 'mail', scope: 'user', file: 'C:\\Users\\sample\\.claude.json' },
      ],
      history: { from: daysAgo(29.5), to: daysAgo(0), files: 12, skippedLines: 3 },
      warnings: ['C:\\Users\\sample\\work\\old\\.claude\\settings.json is not valid JSON.'],
    },
    { github: 41, mail: 0 },
  );
}

export function clean(): Sample {
  return sample([used(rule('Bash(git status)'), 18), used(rule('Bash(npm test)'), 7)]);
}

export function noHistory(): Sample {
  const any = rule('Bash(*)', { scope: 'local' });
  return sample(
    [used(any, 0), used(rule('Bash(npm test)'), 0)],
    [
      {
        id: 'any-command',
        severity: 'high',
        title: 'Any command is allowed',
        reason: 'Claude can run every shell command without asking you.',
        points: 30,
        ruleIds: [any.id],
        suggestion: 'remove',
      },
    ],
    {
      calls: [],
      servers: [{ name: 'mail', scope: 'user', file: '/home/sample/.claude.json' }],
      history: { files: 0, skippedLines: 0 },
    },
  );
}

export function many(): Sample {
  const rules = Array.from({ length: 140 }, (_, i) =>
    rule(`Bash(tool-${i} --option value-${i} ${'x'.repeat((i * 13) % 90)} *)`),
  );
  return sample(
    rules.map((entry, i) => (i % 5 === 0 ? unsure(entry) : used(entry, i % 3 === 0 ? i + 1 : 0))),
    rules.slice(0, 22).map((entry, i) => ({
      id: `made-up-${i}`,
      severity: i % 4 === 0 ? 'high' : i % 2 === 0 ? 'medium' : 'low',
      title: `Made-up problem number ${i + 1}`,
      reason: 'A one-line reason that explains the risk in plain words.',
      points: i < 10 ? 10 : 0,
      ruleIds: [entry.id],
      suggestion: 'remove',
    })),
    {},
    {},
    0,
  );
}
