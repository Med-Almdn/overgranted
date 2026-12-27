import {
  type Candidate,
  candidate,
  PathTracker,
  type ShellCommand,
  type Word,
  WordText,
} from './shell.js';
import { MAYBE, NO, type State, weaker, YES } from './wildcard.js';

const MAX_DEPTH = 40;
/** Claude Code does not analyze longer commands. */
const MAX_LENGTH = 10_000;

const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{']);
const CLOSERS = new Set(['fi', 'done', 'esac', '}']);
const UNSUPPORTED = new Set(['case', 'function', 'coproc', 'esac']);
const EXEC_WRAPPERS = new Set(['watch', 'setsid', 'ionice', 'flock']);
const FIND_ACTION = /^-(?:exec|execdir|ok|okdir|delete|rm|fprint|fprint0|fprintf|fls|files0-from)$/;
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\+?=/;
/** The docs say only known-safe variables are skipped for allow rules, and name just this one. */
const SAFE_VARIABLES = new Set(['NODE_ENV']);

/** More nested wrappers or assignments than this are not followed one by one. */
const MAX_PREFIXES = 20;

class Unsafe extends Error {}

export function parseBash(command: string): ShellCommand {
  if (command.length > MAX_LENGTH) return { candidates: [], paths: [], safe: false };
  const parser = new BashParser(command);
  let safe = true;
  try {
    parser.list(undefined, 0);
  } catch (error) {
    if (!(error instanceof Unsafe)) throw error;
    safe = false;
  }
  if (parser.unsupported) safe = false;
  return { candidates: parser.candidates, paths: parser.tracker.paths, safe };
}

class BashParser {
  candidates: Candidate[] = [];
  tracker = new PathTracker();
  unsupported = false;
  private pos = 0;

  constructor(private src: string) {}

  /** Reads commands until `close` or the end. */
  list(close: ')' | undefined, depth: number): void {
    if (depth > MAX_DEPTH) throw new Unsafe();
    const { src } = this;
    let words: Word[] = [];
    let redirectEnd = -1;
    let redirectStart = -1;
    let afterGroup = false;
    let needsCommand = false;
    const heredocs: { delimiter: string; quoted: boolean; tabs: boolean }[] = [];

    const finish = (operator: string) => {
      const empty = words.length === 0 && redirectEnd < 0 && !afterGroup;
      if (empty && operator !== '\n' && operator !== 'end') throw new Unsafe();
      if (empty && operator === 'end' && needsCommand) throw new Unsafe();
      if (words.length > 0) this.simple(words, redirectStart, redirectEnd);
      if (!empty) needsCommand = false;
      if (operator === '&&' || operator === '||' || operator === '|') needsCommand = true;
      words = [];
      redirectEnd = -1;
      redirectStart = -1;
      afterGroup = false;
    };

    while (this.pos < src.length) {
      const c = src[this.pos] as string;
      const next = src[this.pos + 1];
      if (c === ' ' || c === '\t' || c === '\r') {
        this.pos++;
      } else if (c === '\\' && next === '\n') {
        this.pos += 2;
      } else if (c === '#') {
        while (this.pos < src.length && src[this.pos] !== '\n') this.pos++;
      } else if (c === '\n') {
        this.pos++;
        finish('\n');
        for (const doc of heredocs.splice(0)) this.heredocBody(doc, depth);
      } else if (c === ';') {
        if (next === ';' || next === '&') throw new Unsafe();
        this.pos++;
        finish(';');
      } else if (c === '&' && next === '>') {
        const start = this.pos;
        this.pos += src[this.pos + 2] === '>' ? 3 : 2;
        this.redirectTarget('write', depth);
        if (redirectStart < 0) redirectStart = start;
        redirectEnd = this.pos;
      } else if (c === '&' || c === '|') {
        const double = next === c;
        this.pos += double || (c === '|' && next === '&') ? 2 : 1;
        finish(double ? c + c : c);
      } else if (c === ')') {
        if (close !== ')' || heredocs.length > 0) throw new Unsafe();
        finish('end');
        this.pos++;
        return;
      } else if (c === '(') {
        // Function definitions, arrays and arithmetic are not split.
        const plain = words.every((word) => KEYWORDS.has(src.slice(word.start, word.end)));
        if (!plain || next === '(' || afterGroup) throw new Unsafe();
        this.pos++;
        this.list(')', depth + 1);
        words = [];
        afterGroup = true;
      } else if ((c === '<' || c === '>') && next !== '(') {
        const start = this.pos;
        const previous = words[words.length - 1];
        // `2>file`: the number belongs to the redirect.
        if (previous?.end === start && /^\d+$/.test(src.slice(previous.start, start))) words.pop();
        if (src.startsWith('<<<', start)) {
          this.pos += 3;
          this.redirectTarget('none', depth);
        } else if (src.startsWith('<<', start)) {
          this.pos += 2;
          const tabs = src[this.pos] === '-';
          if (tabs) this.pos++;
          this.blanks();
          const word = this.word(depth);
          const quoted = /['"\\]/.test(src.slice(word.start, word.end));
          heredocs.push({ delimiter: word.value, quoted, tabs });
        } else {
          this.pos++;
          const after = src[this.pos];
          if (after === '&') {
            this.pos++;
            const duplicate = /^(?:\d+-?|-)(?=[\s;|&)<>]|$)/.exec(
              src.slice(this.pos, this.pos + 12),
            );
            if (duplicate) this.pos += duplicate[0].length;
            else this.redirectTarget(c === '>' ? 'write' : 'none', depth);
          } else {
            if (after === '>' || after === '|') this.pos++;
            this.redirectTarget(c === '>' || after === '>' ? 'write' : 'read', depth);
          }
        }
        if (redirectStart < 0) redirectStart = start;
        redirectEnd = this.pos;
      } else {
        if (afterGroup) throw new Unsafe();
        const word = this.word(depth);
        const raw = src.slice(word.start, word.end);
        if (raw === '[[' && words.every((w) => KEYWORDS.has(src.slice(w.start, w.end)))) {
          words.push(word);
          this.testExpression(words, depth);
        } else {
          words.push(word);
        }
      }
    }
    if (close !== undefined || heredocs.length > 0) throw new Unsafe();
    finish('end');
  }

  private blanks(): void {
    for (;;) {
      const c = this.src[this.pos];
      if (c === ' ' || c === '\t') this.pos++;
      else if (c === '\\' && this.src[this.pos + 1] === '\n') this.pos += 2;
      else return;
    }
  }

  private redirectTarget(use: 'write' | 'read' | 'none', depth: number): void {
    this.blanks();
    const word = this.word(depth);
    if (use !== 'none' && word.value !== '/dev/null') this.tracker.add(word, use);
  }

  /** Inside `[[ ]]` the operators are not command separators. */
  private testExpression(words: Word[], depth: number): void {
    while (this.pos < this.src.length) {
      if (/[\s;&|()<>]/.test(this.src[this.pos] as string)) {
        this.pos++;
        continue;
      }
      const word = this.word(depth);
      words.push(word);
      if (this.src.slice(word.start, word.end) === ']]') return;
    }
    throw new Unsafe();
  }

  private word(depth: number): Word {
    const { src } = this;
    const start = this.pos;
    let value = '';
    let dynamic = false;
    while (this.pos < src.length) {
      const c = src[this.pos] as string;
      const next = src[this.pos + 1];
      if ((c === '<' || c === '>') && next === '(') {
        this.pos += 2;
        this.list(')', depth + 1);
        dynamic = true;
        value += '$()';
      } else if (/[\s;&|()<>]/.test(c)) {
        break;
      } else if (c === '\\') {
        if (next === undefined) throw new Unsafe();
        if (next !== '\n') value += next;
        this.pos += 2;
      } else if (c === "'") {
        const end = src.indexOf("'", this.pos + 1);
        if (end < 0) throw new Unsafe();
        value += src.slice(this.pos + 1, end);
        this.pos = end + 1;
      } else if (c === '"') {
        this.pos++;
        const inner = this.quoted('"', depth);
        value += inner.value;
        dynamic ||= inner.dynamic;
      } else if (c === '$' && next === "'") {
        this.pos += 2;
        while (src[this.pos] !== "'") {
          if (this.pos >= src.length) throw new Unsafe();
          this.pos += src[this.pos] === '\\' ? 2 : 1;
        }
        this.pos++;
        dynamic = true;
        value += '$';
      } else if (c === '$' || c === '`') {
        value += this.expansion(depth);
        dynamic = true;
      } else {
        if (c === '*' || c === '?' || c === '[') dynamic = true;
        value += c;
        this.pos++;
      }
    }
    if (this.pos === start) throw new Unsafe();
    return { start, end: this.pos, value, dynamic };
  }

  /** Reads to an unescaped `end`, following substitutions. */
  private quoted(end: '"' | '}', depth: number): { value: string; dynamic: boolean } {
    const { src } = this;
    let value = '';
    let dynamic = false;
    while (this.pos < src.length) {
      const c = src[this.pos] as string;
      if (c === end) {
        this.pos++;
        return { value, dynamic };
      }
      if (c === '\\') {
        const next = src[this.pos + 1] ?? '';
        value += /["\\$`]/.test(next) ? next : next === '\n' ? '' : c + next;
        this.pos += 2;
      } else if (c === '$' || c === '`') {
        value += this.expansion(depth);
        dynamic = true;
      } else if (end === '}' && c === "'") {
        const close = src.indexOf("'", this.pos + 1);
        if (close < 0) throw new Unsafe();
        this.pos = close + 1;
      } else if (end === '}' && c === '"') {
        this.pos++;
        this.quoted('"', depth);
      } else {
        value += c;
        this.pos++;
      }
    }
    throw new Unsafe();
  }

  /** Reads `$name`, `${...}`, `$(...)`, `$((...))` or backticks. */
  private expansion(depth: number): string {
    if (depth > MAX_DEPTH) throw new Unsafe();
    const { src } = this;
    const start = this.pos;
    if (src[start] === '`') {
      let inner = '';
      this.pos++;
      while (src[this.pos] !== '`') {
        if (this.pos >= src.length) throw new Unsafe();
        if (src[this.pos] === '\\' && /[`\\$]/.test(src[this.pos + 1] ?? '')) this.pos++;
        inner += src[this.pos];
        this.pos++;
      }
      this.pos++;
      this.nested(inner, depth + 1);
      return '$()';
    }
    if (src.startsWith('$((', start)) {
      const end = src.indexOf('))', start);
      if (end < 0 || /[`'"]|\$\(/.test(src.slice(start + 3, end))) throw new Unsafe();
      this.pos = end + 2;
      return '$()';
    }
    if (src.startsWith('$(', start)) {
      this.pos += 2;
      this.list(')', depth + 1);
      return '$()';
    }
    if (src.startsWith('${', start)) {
      this.pos += 2;
      this.quoted('}', depth + 1);
      return src.slice(start, this.pos);
    }
    if (src.startsWith('$[', start)) throw new Unsafe();
    this.pos++;
    return '$';
  }

  private nested(text: string, depth: number): void {
    const outer = { src: this.src, pos: this.pos };
    this.src = text;
    this.pos = 0;
    this.list(undefined, depth);
    this.src = outer.src;
    this.pos = outer.pos;
  }

  private heredocBody(
    doc: { delimiter: string; quoted: boolean; tabs: boolean },
    depth: number,
  ): void {
    const { src } = this;
    const start = this.pos;
    let lineStart = start;
    while (lineStart <= src.length) {
      let lineEnd = src.indexOf('\n', lineStart);
      if (lineEnd < 0) lineEnd = src.length;
      let line = src.slice(lineStart, lineEnd).replace(/\r$/, '');
      if (doc.tabs) line = line.replace(/^\t+/, '');
      if (line === doc.delimiter) {
        if (!doc.quoted) this.heredocSubstitutions(src.slice(start, lineStart), depth);
        this.pos = lineEnd;
        return;
      }
      lineStart = lineEnd + 1;
    }
    throw new Unsafe();
  }

  private heredocSubstitutions(body: string, depth: number): void {
    const outer = { src: this.src, pos: this.pos };
    this.src = body;
    this.pos = 0;
    while (this.pos < body.length) {
      const c = body[this.pos];
      if (c === '\\') this.pos += 2;
      else if (c === '$' || c === '`') this.expansion(depth + 1);
      else this.pos++;
    }
    this.src = outer.src;
    this.pos = outer.pos;
  }

  /** Adds the texts that rules are compared with for one simple command. */
  private simple(all: Word[], redirectStart: number, redirectEnd: number): void {
    const { src } = this;
    const text = new WordText(src, all);
    const raw = (index: number) => {
      const word = all[index];
      return word ? src.slice(word.start, word.end) : '';
    };
    let at = 0;
    while (KEYWORDS.has(raw(at)) || CLOSERS.has(raw(at))) at++;
    if (at > 0) this.add(text, 0, MAYBE, MAYBE);
    if (at >= all.length) return;
    if (UNSUPPORTED.has(raw(at))) {
      this.unsupported = true;
      return;
    }
    if (raw(at) === 'for' || raw(at) === 'select') {
      this.add(text, at, MAYBE, MAYBE);
      return;
    }
    const first = at;

    let allow: State = YES;
    let block: State = YES;
    for (let prefixes = 0; ; prefixes++) {
      const before = at;
      const assignment = ASSIGNMENT.exec(raw(at));
      if (assignment) {
        if (!SAFE_VARIABLES.has(assignment[1] ?? '')) allow = weaker(allow, MAYBE);
        at++;
      } else {
        const step = stripWrapper(all, at);
        if (!step) break;
        at = step.at;
        allow = weaker(allow, step.state);
        block = weaker(block, step.state);
      }
      // Every text is compared with the rules, so their number is limited.
      if (prefixes < MAX_PREFIXES) this.add(text, before, MAYBE, MAYBE);
      else this.unsupported = true;
      if (at >= all.length) return;
    }

    const rest = all.slice(at);
    const name = rest[0]?.value ?? '';
    const guarded =
      EXEC_WRAPPERS.has(name) ||
      (name === 'find' && rest.some((word) => FIND_ACTION.test(word.value)));
    this.add(text, at, allow, block, guarded);

    // `xargs -n1 rm x`: documented as not matching allow rules, not stated for the others.
    if (name === 'xargs') {
      for (let i = 1; i < Math.min(rest.length, 8); i++) this.add(text, at + i, NO, MAYBE);
    }
    if (redirectEnd >= 0) {
      const start = Math.min((all[first] as Word).start, redirectStart);
      const end = Math.max((all[all.length - 1] as Word).end, redirectEnd);
      const full = src.slice(start, end).trim();
      this.candidates.push(candidate(full, allow, block, MAYBE, MAYBE));
    }
    this.tracker.command(rest);
  }

  private add(words: WordText, from: number, allow: State, block: State, guarded = false): void {
    const text = words.from(from);
    this.candidates.push(candidate(text, allow, block, guarded ? weaker(allow, MAYBE) : allow));
    // Same command written with other quotes or spacing.
    const plain = words.plainFrom(from);
    if (plain !== text) {
      this.candidates.push(candidate(plain, weaker(allow, MAYBE), weaker(block, MAYBE)));
    }
  }
}

/** Skips one documented wrapper. Unusual flags make the result uncertain. */
function stripWrapper(words: Word[], at: number): { at: number; state: State } | undefined {
  const value = (index: number) => words[index]?.value ?? '';
  let next = at + 1;
  let state: State = YES;
  switch (value(at)) {
    case 'nohup':
    case 'builtin':
    case 'noglob':
      break;
    case 'command':
      if (/^-[a-zA-Z]*[vV]/.test(value(next))) return undefined;
      break;
    case 'xargs':
      if (value(next).startsWith('-')) return undefined;
      break;
    case 'time':
      break;
    case 'nice':
      if (value(next) === '-n') next += 2;
      else if (/^-(?:n?-?\d+|-adjustment=-?\d+)$/.test(value(next))) next++;
      break;
    case 'stdbuf':
      while (/^-[ioe]/.test(value(next))) next += value(next).length === 2 ? 2 : 1;
      break;
    case 'timeout':
      while (value(next).startsWith('-')) {
        if (/^-[ks]$/.test(value(next)) || /^--(?:signal|kill-after)$/.test(value(next))) next += 2;
        else next++;
      }
      if (!/^\d+(?:\.\d+)?[smhd]?$/.test(value(next))) state = MAYBE;
      next++;
      break;
    default:
      return undefined;
  }
  while (value(next).startsWith('-')) {
    next++;
    state = MAYBE;
  }
  if (next >= words.length) return undefined;
  return { at: next, state };
}
