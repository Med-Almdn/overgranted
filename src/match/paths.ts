import { MAYBE, NO, piecesMatch, type State, weaker, YES } from './wildcard.js';

/** A path split into segments, with a lower-case copy for comparing. */
export interface PathParts {
  raw: string[];
  low: string[];
}

const DRIVE = /^[A-Za-z]:(?=[\\/]|$)/;

/**
 * Turns any spelling of a path into segments: `C:\a`, `C:/a` and `/c/a` become [c, a].
 * Returns undefined when it cannot be made absolute.
 */
export function parsePath(
  path: string,
  base: PathParts | undefined,
  home: PathParts | undefined,
): PathParts | undefined {
  let text = path.replace(/^(?:\\\\|\/\/)[?.][\\/](?=[A-Za-z]:)/, '');
  let start: string[] = [];
  if (DRIVE.test(text)) {
    text = `/${text[0]}${text.slice(2)}`;
  } else if (/^~(?=[\\/]|$)/.test(text)) {
    if (!home) return undefined;
    start = home.raw;
    text = text.slice(1);
  } else if (!/^[\\/]/.test(text)) {
    if (!base) return undefined;
    start = base.raw;
  }
  const raw = [...start];
  for (const segment of text.split(/[\\/]/)) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') raw.pop();
    else raw.push(segment);
  }
  return toParts(raw);
}

function toParts(input: string[]): PathParts {
  let raw = input;
  // macOS keeps these folders under /private.
  if (raw[0] === 'private' && /^(?:tmp|var|etc)$/.test(raw[1] ?? '')) raw = raw.slice(1);
  if (raw[0]?.length === 1) raw = [raw[0].toLowerCase(), ...raw.slice(1)];
  return { raw, low: raw.map((segment) => segment.toLowerCase()) };
}

/** Windows paths ignore case. Others may or may not, depending on the disk. */
const ignoresCase = (path: PathParts) => /^[a-z]$/.test(path.raw[0] ?? '');

export function startsWithPath(path: PathParts, folder: PathParts): State {
  if (folder.low.length > path.low.length) return NO;
  let state: State = YES;
  for (let i = 0; i < folder.low.length; i++) {
    if (folder.low[i] !== path.low[i]) return NO;
    if (folder.raw[i] !== path.raw[i] && !ignoresCase(path)) state = MAYBE;
  }
  return state;
}

type Token = string | { any: true } | { star: true } | { not: boolean; ranges: [string, string][] };
type Segment =
  | { kind: 'deep' }
  | { kind: 'text'; raw: string; low: string }
  | { kind: 'pieces'; raw: string[]; low: string[] }
  | { kind: 'tokens'; tokens: Token[] };

const DEEP: Segment = { kind: 'deep' };
const literal = (raw: string): Segment => ({ kind: 'text', raw, low: raw.toLowerCase() });

export interface PatternContext {
  decision: 'allow' | 'ask' | 'deny';
  /** Folder that a leading `/` stands for. */
  settingsAnchor: PathParts | undefined;
  /** True when a session may have used another folder inside settingsAnchor. */
  anchorVaries: boolean;
  home: PathParts | undefined;
}

export interface PathPattern {
  /** The result can never be trusted enough to call the rule unused. */
  unsure: boolean;
  /** A segment every matching path contains, for quick lookups. */
  key: string | undefined;
  /** Like `key`, but from the rule's own text. */
  hint: string | undefined;
  match(path: PathParts, cwd: PathParts | undefined): State;
  /** Whether something below this folder could match. */
  reaches(folder: PathParts): boolean;
}

/** Compiles a Read or Edit path in gitignore syntax. */
export function compilePattern(spec: string, context: PatternContext): PathPattern {
  // Escapes, classes and braces are easy to misread, so they are evaluated but never trusted.
  let unsure = /[\\[\]{}]/.test(spec) || spec !== spec.trim() || /^[!#]/.test(spec);
  let text = spec.startsWith('!') ? spec.slice(1) : spec;
  if (DRIVE.test(text)) {
    unsure = true;
    text = `//${text[0]}${text.slice(2)}`;
  }
  text = text.replace(/\\/g, '/');
  if (/^\/\/[A-Za-z]:(?:\/|$)/.test(text)) {
    unsure = true;
    text = `//${text[2]}${text.slice(4)}`;
  }
  const folderOnly = text.endsWith('/');

  let anchor: PathParts | undefined;
  let relative = false;
  let varies = false;
  if (text.startsWith('//')) {
    anchor = { raw: [], low: [] };
    text = text.slice(2).replace(/^([A-Za-z])(?=\/|$)/, (letter) => letter.toLowerCase());
    text = text.replace(/^private\/(?=(?:tmp|var|etc)(?:\/|$))/, '');
  } else if (/^~(?:\/|$)/.test(text)) {
    anchor = context.home;
    text = text.slice(1);
    if (!anchor) unsure = true;
  } else if (text.startsWith('/')) {
    anchor = context.settingsAnchor;
    varies = context.anchorVaries;
    if (!anchor) unsure = true;
  } else {
    relative = true;
    if (text.startsWith('~')) unsure = true;
  }

  const dotted = text.startsWith('./');
  const names = text.split('/').filter((name) => name !== '' && name !== '.');
  if (names.includes('..') || names.length === 0 || names.length > 100) unsure = true;
  const segments = names.map(compileSegment);
  if (names.some((name) => name.length > 500)) unsure = true;

  let anyDepth = false;
  if (relative && !dotted) {
    const single = names.length === 2 && names[1] === '**' && names[0] !== '**';
    anyDepth = names.length === 1 || (single && context.decision !== 'allow');
  }
  const full = anchor ? [...anchor.raw.map(literal), ...segments] : segments;
  const floating = [DEEP, ...segments];
  const settled = (state: State, exact: boolean): State =>
    // `build/` matches folders only, and the history does not say which paths are folders.
    exact && folderOnly ? weaker(state, MAYBE) : state;

  const lastText = (list: Segment[]) => {
    const found = list.findLast((segment) => segment.kind === 'text');
    return found?.kind === 'text' ? found.low : undefined;
  };
  const hint = lastText(segments);
  return {
    unsure,
    // When the anchor varies, a match need not contain the anchor's own folders.
    key: varies ? hint : lastText(full),
    hint,
    match(path, cwd) {
      if (anchor) {
        const state = matchSegments(full, path, 0);
        if (state !== NO) return settled(state, path.low.length === full.length);
        if (!varies) return NO;
        if (startsWithPath(path, anchor) !== NO) {
          return weaker(matchSegments(floating, path, anchor.low.length), MAYBE);
        }
        // Work in another folder, such as a worktree, anchors there instead.
        const elsewhere = cwd !== undefined && startsWithPath(cwd, anchor) === NO;
        return elsewhere ? weaker(matchSegments(floating, path, 0), MAYBE) : NO;
      }
      if (relative && cwd) {
        const inside = startsWithPath(path, cwd);
        if (inside !== NO) {
          const from = cwd.low.length;
          const state = matchSegments(anyDepth ? floating : segments, path, from);
          if (state !== NO) {
            return settled(weaker(state, inside), path.low.length - from === segments.length);
          }
        }
      }
      // Sessions can start elsewhere or have more folders, which the history does not record.
      return weaker(matchSegments(floating, path, 0), MAYBE);
    },
    reaches(folder) {
      if (!anchor) return true;
      for (let i = 0; i < full.length && i < folder.low.length; i++) {
        const segment = full[i] as Segment;
        if (segment.kind !== 'text') return true;
        if (segment.low !== folder.low[i]) return varies;
      }
      return true;
    },
  };
}

function compileSegment(name: string): Segment {
  if (name === '**') return DEEP;
  if (!/[*?[]/.test(name)) return literal(name);
  if (!/[?[]/.test(name)) {
    return { kind: 'pieces', raw: name.split('*'), low: name.toLowerCase().split('*') };
  }
  const tokens: Token[] = [];
  const text = name.toLowerCase();
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    const end = c === '[' ? text.indexOf(']', i + 2) : -1;
    if (c === '*') tokens.push({ star: true });
    else if (c === '?') tokens.push({ any: true });
    else if (end > 0) {
      const not = text[i + 1] === '!' || text[i + 1] === '^';
      const ranges: [string, string][] = [];
      for (let j = i + (not ? 2 : 1); j < end; j++) {
        const from = text[j] as string;
        if (text[j + 1] === '-' && j + 2 < end) {
          ranges.push([from, text[j + 2] as string]);
          j += 2;
        } else ranges.push([from, from]);
      }
      tokens.push({ not, ranges });
      i = end;
    } else tokens.push(c);
  }
  return { kind: 'tokens', tokens };
}

/** Matches from segment `from`. A pattern that matches a folder also matches everything below it. */
function matchSegments(pattern: Segment[], path: PathParts, from: number): State {
  if (!walk(pattern, path.low, from, 'low')) return NO;
  return ignoresCase(path) || walk(pattern, path.raw, from, 'raw') ? YES : MAYBE;
}

function walk(pattern: Segment[], path: string[], from: number, form: 'raw' | 'low'): boolean {
  let p = 0;
  let s = from;
  let deepAt = -1;
  let resume = from;
  while (p < pattern.length) {
    const segment = pattern[p] as Segment;
    if (segment.kind === 'deep') {
      deepAt = p++;
      resume = s;
    } else if (s < path.length && segmentMatches(segment, path[s] as string, form)) {
      p++;
      s++;
    } else if (deepAt >= 0 && resume < path.length) {
      p = deepAt + 1;
      s = ++resume;
    } else {
      return false;
    }
  }
  return true;
}

function segmentMatches(segment: Segment, name: string, form: 'raw' | 'low'): boolean {
  if (segment.kind === 'text') return segment[form] === name;
  if (segment.kind === 'pieces') return piecesMatch(segment[form], name);
  return segment.kind === 'tokens' && tokensMatch(segment.tokens, name.toLowerCase());
}

function tokensMatch(tokens: Token[], text: string): boolean {
  let t = 0;
  let i = 0;
  let starAt = -1;
  let resume = 0;
  while (i < text.length) {
    const token = tokens[t];
    if (typeof token === 'object' && 'star' in token) {
      starAt = t++;
      resume = i;
    } else if (token !== undefined && tokenMatches(token, text[i] as string)) {
      t++;
      i++;
    } else if (starAt >= 0) {
      t = starAt + 1;
      i = ++resume;
    } else {
      return false;
    }
  }
  while (t < tokens.length) {
    const token = tokens[t++];
    if (typeof token !== 'object' || !('star' in token)) return false;
  }
  return true;
}

function tokenMatches(token: Token, c: string): boolean {
  if (typeof token === 'string') return token === c;
  if ('any' in token) return true;
  return 'ranges' in token && token.ranges.some(([a, b]) => c >= a && c <= b) !== token.not;
}
