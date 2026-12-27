import type { Decision } from '../types.js';
import { MAYBE, NO, type State, wildcardMatch, YES } from './wildcard.js';

/** Tools in the official reference, plus names used by older versions. */
const KNOWN = new Set(
  `Agent Artifact AskUserQuestion Bash CodeHost CronCreate CronDelete CronList Edit EndConversation
  EnterPlanMode EnterWorktree ExitPlanMode ExitWorktree Glob Grep ListAgents ListConnectors
  ListMcpResourcesTool ListPlugins ListSkills LSP McpEvents Monitor NotebookEdit PowerShell
  propose_skills PushNotification Read ReadMcpResourceTool ReadNotifications RemoteTrigger REPL
  ReportFindings ScheduleWakeup SearchMcpRegistry SearchPlugins SearchSkills SendFeedback
  SendMessage SendUserFile ShareOnboardingGuide Skill SubagentHandback SuggestConnectors
  SuggestPluginInstall SuggestSkills TaskCreate TaskGet TaskList TaskOutput TaskStop TaskUpdate
  TodoWrite ToolSearch WaitForMcpServers WebFetch WebSearch Workflow Write
  Task MultiEdit LS NotebookRead KillShell KillBash BashOutput SlashCommand`.split(/\s+/),
);

export const isKnownTool = (name: string) => KNOWN.has(name);

/** Bare rules whose reach over a second tool is likely but not documented. */
const RELATED: Record<string, string[]> = {
  Bash: ['Monitor'],
  Edit: ['Write', 'NotebookEdit', 'MultiEdit'],
  Read: ['Grep', 'Glob', 'LSP', 'LS', 'NotebookRead'],
  TaskStop: ['KillShell', 'KillBash'],
  KillShell: ['TaskStop', 'KillBash'],
  KillBash: ['TaskStop', 'KillShell'],
  TaskOutput: ['BashOutput'],
  BashOutput: ['TaskOutput'],
  Skill: ['SlashCommand'],
  SlashCommand: ['Skill'],
};

/** A whole-tool deny also covers these Cowork tools. */
const COWORK: Record<string, string> = {
  mcp__workspace__bash: 'Bash',
  mcp__workspace__web_fetch: 'WebFetch',
};

export const normalizeServer = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, '_');

/** The server name, when an MCP rule covers a whole server. */
export function wholeServer(name: string): string | undefined {
  if (!name.startsWith('mcp__')) return undefined;
  const body = name.endsWith('__*') ? name.slice(5, -3) : name.slice(5);
  if (body === '' || body.includes('*')) return undefined;
  return body.includes('__') && !name.endsWith('__*') ? undefined : body;
}

/** Matches the tool-name part of a rule. */
export function matchName(
  name: string,
  tool: string,
  decision: Decision,
  servers: string[],
): State {
  if (name.startsWith('mcp__')) return matchMcp(name, tool, decision, servers);
  if (name.includes('*')) {
    // Allow rules with such a pattern are skipped by Claude Code.
    if (!wildcardMatch(name, tool)) return NO;
    return decision === 'allow' ? MAYBE : YES;
  }
  if (tool === name) return YES;
  if ((name === 'Task' && tool === 'Agent') || (name === 'Agent' && tool === 'Task')) return YES;
  if (Object.hasOwn(COWORK, tool) && COWORK[tool] === name) {
    return decision === 'deny' ? YES : decision === 'ask' ? MAYBE : NO;
  }
  if (Object.hasOwn(RELATED, name) && RELATED[name]?.includes(tool)) return MAYBE;
  return tool.toLowerCase() === name.toLowerCase() ? MAYBE : NO;
}

function matchMcp(name: string, tool: string, decision: Decision, servers: string[]): State {
  if (!tool.startsWith('mcp__')) return NO;
  const direct = matchMcpExact(name, tool, decision, servers);
  if (direct !== NO) return direct;
  // The rule may use the configured spelling instead of the one in tool names.
  const fixed = name.replace(/[^A-Za-z0-9_*-]/g, '_');
  return fixed !== name && matchMcpExact(fixed, tool, decision, servers) !== NO ? MAYBE : NO;
}

function matchMcpExact(name: string, tool: string, decision: Decision, servers: string[]): State {
  if (name.includes('*')) {
    if (!wildcardMatch(name, tool)) return NO;
    const server = name.slice(5, name.indexOf('*'));
    return decision !== 'allow' || /.__/.test(server) ? YES : MAYBE;
  }
  if (tool === name) return YES;
  if (!tool.startsWith(`${name}__`)) return NO;
  if (decision !== 'allow') return YES;
  // `mcp__a` as an allow rule covers server `a`, but not a server named `a__b`.
  if (wholeServer(name) === undefined) return MAYBE;
  const longer = servers.some(
    (server) => server.startsWith(`${name.slice(5)}__`) && tool.startsWith(`mcp__${server}__`),
  );
  return longer ? MAYBE : YES;
}
