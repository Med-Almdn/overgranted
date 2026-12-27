import { match } from '../../src/match/index.js';
import type {
  Collected,
  Decision,
  McpServer,
  RuleUsage,
  Scope,
  ToolCall,
} from '../../src/types.js';

export const HOME = '/home/sam';
export const PROJECT = '/home/sam/shop';

export interface Setup {
  decision?: Decision;
  scope?: Scope;
  file?: string;
  project?: string;
  servers?: string[];
  incomplete?: boolean;
}

const FILES: Record<Scope, string> = {
  user: `${HOME}/.claude/settings.json`,
  project: `${PROJECT}/.claude/settings.json`,
  local: `${PROJECT}/.claude/settings.local.json`,
  managed: '/etc/claude-code/managed-settings.json',
};

export function call(tool: string, input: Record<string, unknown>, project = PROJECT): ToolCall {
  return { tool, input, at: '2026-12-02T10:00:00.000Z', project };
}

export const NOW = new Date('2026-12-20T00:00:00.000Z');

/** Enough old, unrelated calls for a rule without matches to count as unused. */
export function filler(project = PROJECT, count = 20, at = '2026-11-01T00:00:00.000Z'): ToolCall[] {
  return Array.from({ length: count }, () => ({ ...call('TodoWrite', {}, project), at }));
}

export const bash = (command: string) => call('Bash', { command });

export function run(rules: string[], calls: ToolCall[], setup: Setup = {}) {
  const extra = calls[0] ? filler(calls[0].project) : [];
  return runOnly(rules, [...calls, ...extra], setup);
}

/** Like run, with no calls added. */
export function runOnly(rules: string[], calls: ToolCall[], setup: Setup = {}) {
  const { decision = 'allow', scope = 'user', servers = [] } = setup;
  const file = setup.file ?? FILES[scope];
  const collected: Collected = {
    rules: rules.map((raw, i) => ({ id: `r${i}`, raw, decision, scope, file })),
    calls,
    servers: servers.map((name): McpServer => ({ name, scope: 'project', file: 'x/.mcp.json' })),
    history: { files: 1, skippedLines: 0, incomplete: setup.incomplete ?? false },
    warnings: [],
  };
  return match(collected, NOW);
}

/** used: counted. unused: zero and exact. unsure: zero but not claimed as unused. */
export function verdict(usage: RuleUsage | undefined): 'used' | 'unused' | 'unsure' {
  if (!usage) throw new Error('no usage');
  if (usage.count > 0) return 'used';
  return usage.confidence === 'exact' ? 'unused' : 'unsure';
}

export function check(rule: string, one: ToolCall | string, setup: Setup = {}) {
  const calls = [typeof one === 'string' ? bash(one) : one];
  return verdict(run([rule], calls, setup).usage[0]);
}
