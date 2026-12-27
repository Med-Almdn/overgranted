import { basename, dirname } from 'node:path/posix';
import type { Collected, Rule } from '../types.js';
import { isKnownTool, matchName, normalizeServer, wholeServer } from './names.js';
import { compilePattern, type PathParts, type PathPattern, parsePath } from './paths.js';
import { canonicalHead } from './powershell.js';
import type { Candidate } from './shell.js';
import {
  MAYBE,
  NO,
  piecesMatch,
  type State,
  stronger,
  weaker,
  wildcardMatch,
  YES,
} from './wildcard.js';

type Input = Record<string, unknown>;

/** One spelling of a command rule. `best` limits how sure a match can be. */
export interface CommandPattern {
  text: string;
  pieces: string[];
  /** For `ls *`: the bare command that also matches. */
  bare: string | undefined;
  /** First word, when it has no wildcard. */
  head: string | undefined;
  best: State;
}

export interface CompiledRule {
  index: number;
  rule: Rule;
  /** Never report as unused. */
  unsure: boolean;
  /** Result known from the tool name alone. */
  byName?: (tool: string) => State;
  /** Result that depends on the input. `tools` says which tools to try it on. */
  byInput?: { tools: (tool: string) => boolean; test: (input: Input, tool: string) => State };
  command?: { shell: 'Bash' | 'PowerShell'; patterns: CommandPattern[] };
  path?: { family: string; pattern: PathPattern; best: State; exceptions: PathPattern[] };
  domain?: string;
}

const PRIMARY: Record<string, string> = {
  Bash: 'command',
  PowerShell: 'command',
  Monitor: 'command',
  Read: 'file_path',
  Edit: 'file_path',
  Write: 'file_path',
  MultiEdit: 'file_path',
  Grep: 'path',
  Glob: 'path',
  NotebookEdit: 'notebook_path',
  WebFetch: 'url',
};
const PATH_TOOLS = new Set(['Read', 'Edit', 'Write', 'NotebookEdit', 'MultiEdit', 'Glob', 'Grep']);

export const slashes = (path: string) => path.replace(/\\/g, '/');

/** The folder that holds `.claude`, or undefined when the file is somewhere else. */
export function settingsParent(file: string): string | undefined {
  const folder = dirname(slashes(file));
  return basename(folder).toLowerCase() === '.claude' ? dirname(folder) : undefined;
}

export function findHome(collected: Collected): PathParts | undefined {
  const found = new Map<string, PathParts>();
  const add = (path: string | undefined) => {
    const parts = path === undefined ? undefined : parsePath(path, undefined, undefined);
    if (parts) found.set(parts.low.join('/'), parts);
  };
  for (const rule of collected.rules) if (rule.scope === 'user') add(settingsParent(rule.file));
  for (const server of collected.servers) {
    const file = slashes(server.file);
    if (server.scope === 'user' && basename(file) === '.claude.json') add(dirname(file));
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}

export function compileRules(collected: Collected): CompiledRule[] {
  const home = findHome(collected);
  const servers = [...new Set(collected.servers.map((server) => normalizeServer(server.name)))];
  const compiled = collected.rules.map((rule, index) => compile(rule, index, home, servers));

  // `Read(!x)` limits the earlier Read rules of the same list.
  const negations = new Map<string, PathPattern[]>();
  for (const item of compiled.toReversed()) {
    if (!item.path || item.rule.decision === 'allow') continue;
    const list = `${item.rule.file}\n${item.rule.decision}\n${item.path.family}`;
    const later = negations.get(list) ?? [];
    if (/^\w+\(!/.test(item.rule.raw)) negations.set(list, [...later, item.path.pattern]);
    else item.path.exceptions = later;
  }
  return compiled;
}

function compile(
  rule: Rule,
  index: number,
  home: PathParts | undefined,
  servers: string[],
): CompiledRule {
  const { raw, decision } = rule;
  const out: CompiledRule = { index, rule, unsure: false };
  const open = raw.indexOf('(');
  const name = open < 0 ? raw : raw.slice(0, open);
  const named = (best: State) => {
    out.byName = (tool) => weaker(matchName(name, tool, decision, servers), best);
  };

  if (open < 0) {
    named(YES);
    if (name.startsWith('mcp__')) {
      const server = wholeServer(name);
      if (server !== undefined) out.byInput = serverExtras(normalizeServer(server));
      if (/^mcp__(?:__|$)/.test(name) || /[^*]__$/.test(name)) out.unsure = true;
    } else if (!name.includes('*') && !isKnownTool(name)) {
      out.unsure = true;
    }
    return out;
  }

  const spec = raw.slice(open + 1, -1);
  if (!raw.endsWith(')') || spec === '' || name.includes('*') || !/^[^\s]+$/.test(name)) {
    named(MAYBE);
    out.unsure = true;
    return out;
  }

  const param = /^\s*([A-Za-z_]\w*)\s*:([\s\S]*)$/.exec(spec);
  const field = param?.[1] ?? '';
  const wanted = (param?.[2] ?? '').trim();

  if (name.startsWith('mcp__')) {
    if (param && decision !== 'allow' && wholeServer(name) === undefined) {
      out.byInput = {
        tools: (tool) => matchName(name, tool, decision, servers) === YES && tool === name,
        test: (input) => matchMcpParam(input, field, wanted),
      };
    } else {
      // Documented as skipped, so the rule never takes effect. Do not call it unused either.
      named(MAYBE);
      if (param || decision !== 'allow') out.unsure = true;
    }
    return out;
  }

  const primary = Object.hasOwn(PRIMARY, name) ? PRIMARY[name] : undefined;
  if (primary !== undefined && new RegExp(`^\\s*${primary}\\s*:`).test(spec)) out.unsure = true;
  const same = (tool: string) => matchName(name, tool, decision, servers) === YES;
  if (param && field !== primary) {
    // Allow rules do not support this form, so there it only shows the intent.
    const best = decision === 'allow' ? MAYBE : YES;
    out.byInput = { tools: same, test: (input) => weaker(matchParam(input, field, wanted), best) };
  }

  if (name === 'Bash' || name === 'PowerShell') {
    if (spec === '*') named(YES);
    else {
      out.command = { shell: name, patterns: commandPatterns(spec, name) };
      if (spec !== spec.trim() || spec === ':*') out.unsure = true;
    }
  } else if (PATH_TOOLS.has(name)) {
    const parent = settingsParent(rule.file);
    const project = rule.scope === 'project' || rule.scope === 'local';
    const anchorPath = project
      ? parent
      : rule.scope === 'user'
        ? dirname(slashes(rule.file))
        : undefined;
    const pattern = compilePattern(spec, {
      decision,
      settingsAnchor: anchorPath ? parsePath(anchorPath, undefined, undefined) : undefined,
      anchorVaries: project,
      home,
    });
    out.unsure ||= pattern.unsure;
    // Path rules for tools other than Read and Edit are accepted but documented as not matching.
    const effective = name === 'Read' || name === 'Edit' || spec === '*';
    out.path = { family: name, pattern, best: effective ? YES : MAYBE, exceptions: [] };
    if (spec.startsWith('!')) out.path.best = MAYBE;
  } else if (name === 'WebFetch') {
    const domain = /^\s*domain\s*:\s*([^\s/:?#@]+)\s*$/i.exec(spec)?.[1];
    if (domain === undefined) {
      out.unsure = true;
      if (!out.byInput) named(MAYBE);
    } else {
      out.domain = domain.toLowerCase().replace(/\.$/, '');
    }
  } else if (name === 'Agent' || name === 'Task') {
    const next = out.byInput;
    out.byInput = {
      tools: same,
      test: (input) => {
        const state = matchAgent(spec, input);
        if (state === YES || !next) return state;
        return stronger(state, next.test(input, name));
      },
    };
    if (/[,*]/.test(spec) && !param) out.unsure = true;
  } else if (name === 'Skill') {
    const next = out.byInput;
    out.byInput = {
      tools: same,
      test: (input) => {
        const state = matchSkill(field === 'skill' ? wanted : spec, input, decision !== 'allow');
        if (state === YES || !next) return state;
        return stronger(state, next.test(input, name));
      },
    };
  } else if (!param) {
    // No specifier is documented for this tool. `/cd` rules leave no trace in the history.
    named(MAYBE);
    out.unsure = true;
  } else if (!isKnownTool(name)) {
    out.unsure = true;
  }
  return out;
}

const scalar = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

function matchParam(input: Input, field: string, wanted: string): State {
  const value = Object.hasOwn(input, field) ? input[field] : undefined;
  if (!scalar(value)) return NO;
  if (wildcardMatch(wanted, String(value))) return YES;
  return wildcardMatch(wanted.toLowerCase(), String(value).toLowerCase()) ? MAYBE : NO;
}

function matchMcpParam(input: Input, field: string, wanted: string): State {
  const low = wanted.toLowerCase();
  for (const [key, value] of Object.entries(input)) {
    if (key.toLowerCase() !== field.toLowerCase()) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'object' && item !== null) return YES;
      if (scalar(item) && wildcardMatch(low, String(item).toLowerCase())) return YES;
    }
  }
  return NO;
}

function matchAgent(spec: string, input: Input): State {
  const type = input.subagent_type;
  // Without a type Claude Code picks one, normally general-purpose.
  if (typeof type !== 'string') return /^(?:general-purpose|fork)$/i.test(spec) ? MAYBE : NO;
  if (type === spec) return YES;
  const low = type.toLowerCase();
  return spec
    .toLowerCase()
    .split(',')
    .map((part) => part.trim())
    .some((part) => wildcardMatch(part, low) || low.endsWith(`:${part}`))
    ? MAYBE
    : NO;
}

function matchSkill(spec: string, input: Input, blocks: boolean): State {
  if (typeof input.skill !== 'string') return MAYBE;
  const skill = input.skill.replace(/^\//, '');
  const wanted = spec.replace(/^\//, '');
  const args = typeof input.args === 'string' && input.args !== '' ? ` ${input.args}` : '';
  if (wanted === skill) return args === '' ? YES : MAYBE;
  const prefix = /^(.*\S)(?::| )\*$/s.exec(wanted)?.[1];
  if (prefix !== undefined && !prefix.includes('*')) {
    if (skill === prefix || skill.startsWith(`${prefix}:`)) return YES;
    if (`${skill}${args}`.startsWith(`${prefix} `)) return YES;
  } else if (wanted.includes('*') && wildcardMatch(wanted, skill)) {
    return YES;
  }
  const plain = prefix ?? wanted;
  if (skill.endsWith(`:${plain}`)) return blocks ? YES : MAYBE;
  // The one alias the docs name. Others cannot be seen in the history.
  const aliases = ['review', 'code-review'];
  if (aliases.includes(plain) && aliases.includes(skill)) return MAYBE;
  return skill.toLowerCase() === plain.toLowerCase() ? MAYBE : NO;
}

/** A whole-server rule may also act on the server's resources and skills. */
function serverExtras(server: string): CompiledRule['byInput'] {
  return {
    tools: (tool) => tool === 'Skill' || /Mcp/.test(tool),
    test: (input, tool) => {
      if (tool === 'Skill') {
        return String(input.skill).startsWith(`mcp__${server}__`) ? MAYBE : NO;
      }
      return typeof input.server === 'string' && normalizeServer(input.server) === server
        ? MAYBE
        : NO;
    },
  };
}

function commandPatterns(spec: string, shell: 'Bash' | 'PowerShell'): CommandPattern[] {
  const text = shell === 'PowerShell' ? spec.toLowerCase() : spec;
  const out = [commandPattern(text, YES)];
  // Saved rules can hold escaped parentheses and stars.
  const unescaped = text.replace(/\\([()*\\])/g, '$1');
  if (unescaped !== text) out.push(commandPattern(unescaped, MAYBE));
  const trimmed = text.trim();
  if (trimmed !== text) out.push(commandPattern(trimmed, MAYBE));
  if (shell === 'PowerShell') {
    const canonical = canonicalHead(text.replace(/:\*$/, ' *'));
    if (canonical) out.push(commandPattern(canonical.text, MAYBE));
  }
  return out;
}

function commandPattern(spec: string, best: State): CommandPattern {
  const text = spec.replace(/:\*$/, ' *');
  const pieces = text.split('*');
  const head = /^[^\s*]+(?=\s|$)/.exec(text)?.[0];
  const bare = pieces.length === 2 && text.endsWith(' *') ? text.slice(0, -2) : undefined;
  return { text, pieces, bare, head, best };
}

export function matchCommand(pattern: CommandPattern, on: Candidate, allows: boolean): State {
  const wildcard = pattern.pieces.length > 1;
  if (wildcard) {
    if (pattern.bare !== on.text && !piecesMatch(pattern.pieces, on.text)) return NO;
  } else if (pattern.text !== on.text) return NO;
  const limit = allows
    ? wildcard
      ? on.allowWildcard
      : on.allow
    : wildcard
      ? on.blockWildcard
      : on.block;
  return weaker(pattern.best, limit);
}

/** Matches a WebFetch domain. A leading `*.` covers any depth, other stars stay within one label. */
export function matchDomain(domain: string, host: string): boolean {
  if (domain === '*' || domain === host) return true;
  if (!domain.includes('*')) return false;
  const want = domain.split('.');
  const have = host.split('.');
  const deep = want[0] === '*' && want.length > 1;
  if (deep ? have.length < want.length : have.length !== want.length) return false;
  for (let i = 1; i <= want.length - (deep ? 1 : 0); i++) {
    const label = have[have.length - i] ?? '';
    if (label === '' || !wildcardMatch(want[want.length - i] ?? '', label)) return false;
  }
  return true;
}
