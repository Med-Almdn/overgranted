import type { State } from './wildcard.js';

/** One text that a command rule can be compared with. */
export interface Candidate {
  text: string;
  /** Best result an allow rule can get from this text. */
  allow: State;
  /** Best result a deny or ask rule can get from this text. */
  block: State;
  /** Best result an allow rule containing `*` can get. */
  allowWildcard: State;
  /** Best result a deny or ask rule containing `*` can get. */
  blockWildcard: State;
}

/** A path named by a command. `base` is where an earlier `cd` in the same command went. */
export interface ShellPath {
  path: string;
  base: string;
  /** write and read are redirect targets, word is any other argument. */
  use: 'write' | 'read' | 'word';
}

export interface ShellCommand {
  candidates: Candidate[];
  paths: ShellPath[];
  /** False when the command could not be split with confidence. */
  safe: boolean;
}

export interface Word {
  start: number;
  end: number;
  /** Text without quotes and escapes. */
  value: string;
  /** Holds a variable, substitution or unquoted glob, so the value is not final. */
  dynamic: boolean;
}

/** A command's text from any word onward, built once and then sliced. */
export class WordText {
  private text = '';
  private plain = '';
  private readonly textAt: number[] = [];
  private readonly plainAt: number[] = [];

  /** Anything removed between two words is replaced by one space. */
  constructor(src: string, words: Word[]) {
    words.forEach((word, i) => {
      const previous = words[i - 1];
      if (previous) {
        const gap = src.slice(previous.end, word.start);
        this.text += /^[ \t]+$/.test(gap) ? gap : ' ';
        this.plain += ' ';
      }
      this.textAt.push(this.text.length);
      this.plainAt.push(this.plain.length);
      this.text += src.slice(word.start, word.end);
      this.plain += word.value;
    });
  }

  /** The original text. */
  from(index: number): string {
    return this.text.slice(this.textAt[index]);
  }

  /** The same without quotes, escapes and extra spaces. */
  plainFrom(index: number): string {
    return this.plain.slice(this.plainAt[index]);
  }
}

const HOME_PREFIX = /^\$(?:HOME|\{HOME\}|env:USERPROFILE|env:HOME)(?=[\\/]|$)/i;

/** Records the paths of one simple command and follows `cd`. */
export class PathTracker {
  readonly paths: ShellPath[] = [];
  private base: string | undefined = '';

  add(word: Word, use: ShellPath['use']): void {
    if (this.base === undefined || word.value.length > 4096) return;
    const value = word.value.replace(HOME_PREFIX, '~');
    if (value === '' || value.includes('$') || value.includes('`')) return;
    // A redirect target with a glob or variable is not matched with confidence.
    const kind = word.dynamic || value.startsWith('~') ? 'word' : use;
    this.paths.push({ path: value, base: this.base, use: kind });
    const equals = value.indexOf('=');
    if (use === 'word' && equals > 0 && equals < value.length - 1) {
      this.paths.push({ path: value.slice(equals + 1), base: this.base, use });
    }
  }

  command(words: Word[]): void {
    const args = words.slice(1);
    for (const word of args) if (!isFlag(word.value)) this.add(word, 'word');
    for (const word of args) {
      if (word.value.startsWith('--') && word.value.includes('=')) {
        this.add({ ...word, value: word.value.slice(word.value.indexOf('=') + 1) }, 'word');
      }
    }
    if (!/^(?:cd|pushd|chdir|set-location|sl)$/i.test(words[0]?.value ?? '')) return;
    const target = args.find((word) => !word.value.startsWith('-'));
    const value = target?.value.replace(HOME_PREFIX, '~') ?? '~';
    if (this.base === undefined || value.includes('$') || value.includes('`')) {
      this.base = undefined;
    } else if (/^(?:[\\/~]|[A-Za-z]:)/.test(value) || this.base === '') {
      this.base = value;
    } else {
      this.base = `${this.base}/${value}`;
    }
  }
}

const isFlag = (value: string) => value.startsWith('-');

export function candidate(
  text: string,
  allow: State,
  block: State = allow,
  allowWildcard: State = allow,
  blockWildcard: State = block,
): Candidate {
  return { text, allow, block, allowWildcard, blockWildcard };
}
