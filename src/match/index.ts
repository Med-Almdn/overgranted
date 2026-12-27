import type { Collected, Matched, ToolCall } from '../types.js';
import { parseBash } from './bash.js';
import { normalizeServer } from './names.js';
import { type PathParts, parsePath, startsWithPath } from './paths.js';
import { aliasesOf, parsePowerShell } from './powershell.js';
import {
  type CommandPattern,
  type CompiledRule,
  compileRules,
  findHome,
  matchCommand,
  matchDomain,
  settingsParent,
} from './rules.js';
import type { ShellPath } from './shell.js';
import { MAYBE, NO, type State, stronger, weaker, YES } from './wildcard.js';

type Shell = 'Bash' | 'PowerShell';
type Hits = Map<CompiledRule, State>;
interface CommandResult {
  hits: Hits;
  paths: ShellPath[];
  hosts: string[];
  /** Lower-case text, only when the command could not be split. */
  unsplit?: string;
}
interface CallScope {
  parts: PathParts | undefined;
  /** NO means the call was made outside the rule's project. */
  states: State[];
  calls: number;
  oldest?: { at: string; time: number };
}

/** With less history than this, a rule without matches is not called unused. */
export const MIN_CALLS = 20;
export const MIN_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

const FILE_INPUTS = ['file_path', 'notebook_path', 'filePath', 'path'];
const READERS = new Set(['Read', 'Grep', 'Glob', 'LSP', 'NotebookRead', 'LS']);
const EDITORS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);
const SEARCHERS = new Set(['Grep', 'Glob']);
const MAX_PATH = 8192;
const CACHE_LIMIT = 200_000;

/** Says which permission rules the recorded tool calls used. */
export function match(collected: Collected, now: Date = new Date()): Matched {
  return new Matcher(collected).run(now);
}

/** Command patterns grouped by first word, so each command meets few of them. */
class CommandIndex {
  private readonly byHead = new Map<string, [CompiledRule, CommandPattern][]>();
  private readonly general: [CompiledRule, CommandPattern][] = [];
  private readonly wholes: [CompiledRule, CommandPattern][] = [];
  private readonly cache = new Map<string, CommandResult>();

  constructor(
    rules: CompiledRule[],
    private readonly shell: Shell,
    private readonly wantHosts: boolean,
  ) {
    for (const rule of rules) {
      if (rule.command?.shell !== shell) continue;
      for (const pattern of rule.command.patterns) {
        const entry: [CompiledRule, CommandPattern] = [rule, pattern];
        if (pattern.head === undefined) this.general.push(entry);
        else push(this.byHead, pattern.head, entry);
        if (/[;&|\n<>(){}`#]/.test(pattern.text)) this.wholes.push(entry);
      }
    }
  }

  find(command: string): CommandResult {
    const cached = this.cache.get(command);
    if (cached) return cached;
    const parsed = this.shell === 'Bash' ? parseBash(command) : parsePowerShell(command);
    const hits: Hits = new Map();
    const add = (rule: CompiledRule, state: State) => {
      if (state !== NO) hits.set(rule, stronger(hits.get(rule) ?? NO, state));
    };
    const limit = parsed.safe ? YES : MAYBE;
    for (const candidate of parsed.candidates) {
      const head = /^\S*/.exec(candidate.text)?.[0] ?? '';
      for (const list of [this.byHead.get(head) ?? [], this.general]) {
        for (const [rule, pattern] of list) {
          const allows = rule.rule.decision === 'allow';
          add(rule, weaker(matchCommand(pattern, candidate, allows), limit));
        }
      }
    }
    // A rule that itself holds operators can only match the whole text.
    const whole = this.shell === 'Bash' ? command.trim() : command.trim().toLowerCase();
    const everything = { text: whole, allow: MAYBE, block: MAYBE };
    for (const [rule, pattern] of this.wholes) {
      const on = { ...everything, allowWildcard: MAYBE, blockWildcard: MAYBE };
      add(rule, matchCommand(pattern, on, true));
    }
    if (!parsed.safe) this.guess(whole, add);
    const hosts = this.wantHosts ? hostsIn(command) : [];
    const result: CommandResult = { hits, paths: parsed.paths, hosts };
    if (!parsed.safe) result.unsplit = command.toLowerCase();
    if (this.cache.size < CACHE_LIMIT) this.cache.set(command, result);
    return result;
  }

  /** For text that could not be split: any rule whose words all appear may have matched. */
  private guess(text: string, add: (rule: CompiledRule, state: State) => void): void {
    const strip = (value: string) => value.replace(/\\\r?\n|["'`\\]/g, '');
    const plain = strip(text);
    const words = new Set(this.shell === 'PowerShell' ? plain.split(/[\s;|&(){}=,@$[\]<>]+/) : []);
    const present = (word: string) =>
      plain.includes(strip(word)) || aliasesOf(word).some((alias) => words.has(alias));
    const appears = (pattern: CommandPattern) =>
      pattern.pieces.every((piece) => piece.split(/\s+/).every(present));
    for (const list of [...this.byHead.values(), this.general]) {
      for (const [rule, pattern] of list) if (appears(pattern)) add(rule, MAYBE);
    }
  }
}

class Matcher {
  private readonly rules: CompiledRule[];
  private readonly home: PathParts | undefined;
  private readonly count: number[];
  private readonly last: { at: string; time: number }[] = [];
  private readonly unsure: boolean[];
  /** Rules that a call made outside their project would have matched. */
  private readonly outside: boolean[];
  private readonly shells: Record<Shell, CommandIndex>;
  private readonly named = new Map<string, { hits: Hits; inputs: CompiledRule[] }>();
  private readonly scopes = new Map<string, CallScope>();
  private readonly pathsByKey = new Map<string, CompiledRule[]>();
  private readonly pathsWithoutKey: CompiledRule[] = [];
  private readonly searchDenies: CompiledRule[];
  private readonly domains: CompiledRule[];

  constructor(private readonly collected: Collected) {
    this.rules = compileRules(collected);
    this.home = findHome(collected);
    this.count = this.rules.map(() => 0);
    this.unsure = this.rules.map((rule) => rule.unsure);
    this.outside = this.rules.map(() => false);
    this.domains = this.rules.filter((rule) => rule.domain !== undefined);
    const hosts = this.domains.length > 0;
    this.shells = {
      Bash: new CommandIndex(this.rules, 'Bash', hosts),
      PowerShell: new CommandIndex(this.rules, 'PowerShell', hosts),
    };
    const paths = this.rules.filter((rule) => rule.path);
    for (const rule of paths) {
      const key = rule.path?.pattern.key;
      if (key === undefined) this.pathsWithoutKey.push(rule);
      else push(this.pathsByKey, key, rule);
    }
    this.searchDenies = paths.filter(
      (rule) => rule.rule.decision === 'deny' && rule.path?.family === 'Read',
    );
  }

  run(now: Date): Matched {
    for (const call of this.collected.calls) this.call(call);
    const evidence = this.evidence();
    const latestStart = now.getTime() - MIN_DAYS * DAY;
    return {
      usage: this.rules.map(({ rule }, i) => {
        const { calls, oldest } = evidence[i] ?? { calls: 0 };
        const count = this.count[i] ?? 0;
        const proven = calls >= MIN_CALLS && oldest !== undefined && oldest.time <= latestStart;
        const doubtful = this.outside[i] || this.collected.history.incomplete || !proven;
        const unsure = this.unsure[i] || (count === 0 && doubtful);
        const last = this.last[i];
        return {
          rule,
          count,
          ...(last ? { lastUsed: last.at } : {}),
          confidence: unsure ? 'unsure' : 'exact',
          ...(oldest ? { since: oldest.at } : {}),
        };
      }),
      serverUse: this.serverUse(),
    };
  }

  /** Calls made where each rule applies. */
  private evidence(): Pick<CallScope, 'calls' | 'oldest'>[] {
    const found: Pick<CallScope, 'calls' | 'oldest'>[] = this.rules.map(() => ({ calls: 0 }));
    for (const { states, calls, oldest } of this.scopes.values()) {
      found.forEach((item, i) => {
        if (states[i] !== YES) return;
        item.calls += calls;
        if (oldest && (!item.oldest || oldest.time < item.oldest.time)) item.oldest = oldest;
      });
    }
    return found;
  }

  private call(call: ToolCall): void {
    const scope = this.scope(call);
    const time = Date.parse(call.at);
    scope.calls++;
    if (!Number.isNaN(time) && (!scope.oldest || time < scope.oldest.time)) {
      scope.oldest = { at: call.at, time };
    }
    const hits: Hits = new Map();
    const add = (rule: CompiledRule, state: State) => {
      const reach = scope.states[rule.index] ?? NO;
      // It may be a git worktree of the project, where Claude Code applies the same rules.
      if (reach === NO && state !== NO) this.outside[rule.index] = true;
      const limited = weaker(state, reach);
      if (limited !== NO) hits.set(rule, stronger(hits.get(rule) ?? NO, limited));
    };
    const { tool, input } = call;
    const named = this.byName(tool);
    for (const [rule, state] of named.hits) add(rule, state);
    for (const rule of named.inputs) add(rule, rule.byInput?.test(input, tool) ?? NO);

    if (tool === 'Bash' || tool === 'Monitor') this.shell('Bash', call, scope.parts, add);
    else if (tool === 'PowerShell') this.shell('PowerShell', call, scope.parts, add);
    else if (READERS.has(tool) || EDITORS.has(tool)) this.file(call, scope.parts, add);
    else if (tool === 'WebFetch' || tool === 'mcp__workspace__web_fetch') this.webFetch(call, add);
    else if (tool === 'Artifact') {
      // Reading an artifact checks the domain rules for these hosts.
      for (const rule of this.domains) {
        const domain = rule.domain ?? '';
        const hosts = ['claude.ai', 'x.claudeusercontent.com'];
        if (hosts.some((host) => matchDomain(domain, host))) add(rule, MAYBE);
      }
    }

    for (const [{ index }, state] of hits) {
      if (state !== YES) {
        this.unsure[index] = true;
        continue;
      }
      this.count[index] = (this.count[index] ?? 0) + 1;
      const last = this.last[index];
      if (!Number.isNaN(time) && (!last || time > last.time))
        this.last[index] = { at: call.at, time };
    }
  }

  private shell(
    shell: Shell,
    call: ToolCall,
    cwd: PathParts | undefined,
    add: (rule: CompiledRule, state: State) => void,
  ): void {
    const { command } = call.input;
    if (typeof command !== 'string') {
      if (call.tool === 'Monitor') return;
      for (const rule of this.rules) if (rule.command?.shell === shell) add(rule, MAYBE);
      return;
    }
    const found = this.shells[shell].find(command);
    for (const [rule, state] of found.hits) add(rule, state);

    // Path rules also cover redirect targets and, as a best effort, files named in commands.
    if (this.pathsByKey.size + this.pathsWithoutKey.length > 0) {
      for (const { path, base, use } of found.paths) {
        const from = base === '' ? cwd : parsePath(base, cwd, this.home);
        const parts = path.length > MAX_PATH ? undefined : parsePath(path, from, this.home);
        if (!parts) continue;
        const target = use === 'write' ? 'Edit' : use === 'read' ? 'Read' : undefined;
        for (const rule of this.pathRules(parts)) {
          const family = rule.path?.family;
          if (family !== 'Read' && family !== 'Edit') continue;
          const sure = family === target && base === '';
          if (!sure && this.unsure[rule.index]) continue;
          add(rule, weaker(testPath(rule, parts, cwd), sure ? YES : MAYBE));
        }
      }
    }
    if (found.unsplit !== undefined) {
      for (const rule of this.rules) {
        const family = rule.path?.family;
        if (this.unsure[rule.index] || (family !== 'Read' && family !== 'Edit')) continue;
        const hint = rule.path?.pattern.hint;
        if (hint === undefined || found.unsplit.includes(hint)) add(rule, MAYBE);
      }
    }
    // Domain rules also feed the sandbox's allowed hosts.
    for (const host of found.hosts) {
      for (const rule of this.domains) {
        if (!this.unsure[rule.index] && matchDomain(rule.domain ?? '', host)) add(rule, MAYBE);
      }
    }
  }

  private file(
    call: ToolCall,
    cwd: PathParts | undefined,
    add: (rule: CompiledRule, state: State) => void,
  ): void {
    const { tool, input } = call;
    const key = FILE_INPUTS.find((name) => typeof input[name] === 'string');
    const search = SEARCHERS.has(tool);
    const value = key ? String(input[key]) : search ? '.' : '';
    const parts =
      value === '' || value.length > MAX_PATH ? undefined : parsePath(value, cwd, this.home);
    if (!parts) {
      for (const rule of this.rules) add(rule, weaker(coverage(rule, tool), MAYBE));
      return;
    }
    for (const rule of this.pathRules(parts)) {
      const covers = coverage(rule, tool);
      if (covers !== NO) add(rule, weaker(testPath(rule, parts, cwd), covers));
    }
    if (!search) return;
    // Search results leave out denied files, even when the searched folder itself is allowed.
    for (const rule of this.searchDenies) {
      if (!this.unsure[rule.index] && rule.path?.pattern.reaches(parts)) add(rule, MAYBE);
    }
    const glob = typeof input.pattern === 'string' && tool === 'Glob' ? input.pattern : '';
    const folder = /^[^*?[{]*[\\/]/.exec(glob)?.[0];
    const inner =
      folder && folder.length < MAX_PATH ? parsePath(folder, parts, this.home) : undefined;
    if (inner) {
      for (const rule of this.pathRules(inner)) {
        add(rule, weaker(weaker(testPath(rule, inner, cwd), coverage(rule, tool)), MAYBE));
      }
    }
  }

  private webFetch(call: ToolCall, add: (rule: CompiledRule, state: State) => void): void {
    let host: string | undefined;
    try {
      host = new URL(String(call.input.url)).hostname.toLowerCase().replace(/\.$/, '');
    } catch {}
    for (const rule of this.domains) {
      if (host === undefined) add(rule, MAYBE);
      else if (matchDomain(rule.domain ?? '', host)) {
        add(rule, call.tool === 'WebFetch' ? YES : MAYBE);
      }
    }
  }

  private *pathRules(path: PathParts): Iterable<CompiledRule> {
    if (this.pathsByKey.size > 0) {
      for (const segment of new Set(path.low)) yield* this.pathsByKey.get(segment) ?? [];
    }
    yield* this.pathsWithoutKey;
  }

  private byName(tool: string): { hits: Hits; inputs: CompiledRule[] } {
    let found = this.named.get(tool);
    if (!found) {
      found = { hits: new Map(), inputs: [] };
      for (const rule of this.rules) {
        const state = rule.byName?.(tool) ?? NO;
        if (state !== NO) found.hits.set(rule, state);
        if (rule.byInput?.tools(tool)) found.inputs.push(rule);
      }
      this.named.set(tool, found);
    }
    return found;
  }

  /** Which rules apply to calls made in this folder and session. */
  private scope({ project, sessionStart = '' }: ToolCall): CallScope {
    const key = `${project}\n${sessionStart}`;
    let found = this.scopes.get(key);
    if (!found) {
      const parse = (path: string) =>
        path === '' ? undefined : parsePath(path, undefined, undefined);
      const parts = parse(project);
      const places = [parts, parse(sessionStart)].filter((place) => place !== undefined);
      const folders = new Map<string, State>();
      const states = this.rules.map(({ rule }) => {
        if (rule.scope === 'user' || rule.scope === 'managed') return YES;
        let state = folders.get(rule.file);
        if (state === undefined) {
          const parent = settingsParent(rule.file);
          const folder = parent === undefined ? undefined : parsePath(parent, undefined, undefined);
          state =
            places.length > 0 && folder
              ? places.map((place) => startsWithPath(place, folder)).reduce(stronger)
              : MAYBE;
          folders.set(rule.file, state);
        }
        return state;
      });
      found = { parts, states, calls: 0 };
      this.scopes.set(key, found);
    }
    return found;
  }

  private serverUse(): Record<string, number> {
    const names = [...new Set(this.collected.servers.map((server) => server.name))];
    const totals = new Map(names.map((name) => [name, 0]));
    const prefixes = names.map((name) => [name, `mcp__${normalizeServer(name)}__`] as const);
    const byTool = new Map<string, string[]>();
    for (const { tool, input } of this.collected.calls) {
      let used: string[];
      if (tool.startsWith('mcp__')) {
        used = byTool.get(tool) ?? prefixes.filter(([, p]) => tool.startsWith(p)).map(([n]) => n);
        byTool.set(tool, used);
      } else if (tool.includes('Mcp') && typeof input.server === 'string') {
        const server = normalizeServer(input.server);
        used = names.filter((name) => normalizeServer(name) === server);
      } else continue;
      for (const name of used) totals.set(name, (totals.get(name) ?? 0) + 1);
    }
    return Object.fromEntries(totals);
  }
}

/** Whether a path rule applies to a file tool at all. */
function coverage({ path, rule }: CompiledRule, tool: string): State {
  if (!path) return NO;
  if (path.family === 'Read') {
    if (READERS.has(tool)) return path.best;
    // A Read deny also stops these tools. NotebookEdit is documented as not covered.
    if (rule.decision !== 'deny') return NO;
    return tool === 'Edit' || tool === 'Write' ? path.best : tool === 'MultiEdit' ? MAYBE : NO;
  }
  if (path.family === 'Edit') {
    if (EDITORS.has(tool)) return path.best;
    // An Edit allow also grants reading the same path.
    return READERS.has(tool) && rule.decision === 'allow' ? path.best : NO;
  }
  return path.family === tool ? path.best : NO;
}

function testPath({ path }: CompiledRule, parts: PathParts, cwd: PathParts | undefined): State {
  if (!path) return NO;
  const state = path.pattern.match(parts, cwd);
  if (state === NO) return NO;
  return path.exceptions.some((item) => item.match(parts, cwd) !== NO) ? MAYBE : state;
}

/** Host-like words in a command, found without backtracking. */
function hostsIn(command: string): string[] {
  const found = new Set<string>();
  for (const word of command.toLowerCase().split(/[^a-z0-9.-]/)) {
    if (word.length < 254 && /^[^.].*\.[^.]/.test(word)) found.add(word);
  }
  return [...found];
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
