import {
  type Candidate,
  candidate,
  PathTracker,
  type ShellCommand,
  type Word,
  WordText,
} from './shell.js';
import { MAYBE, type State, weaker, YES } from './wildcard.js';

const MAX_DEPTH = 40;
const MAX_LENGTH = 10_000;

const table = (text: string) =>
  new Map(
    text
      .trim()
      .split(/\s+/)
      .map((pair) => pair.split('=') as [string, string]),
  );

/** The docs say "common aliases" without a full list. These are the everyday ones. */
const COMMON = table(`
  gci=get-childitem ls=get-childitem dir=get-childitem cat=get-content gc=get-content
  type=get-content cd=set-location sl=set-location chdir=set-location cp=copy-item copy=copy-item
  cpi=copy-item mv=move-item move=move-item mi=move-item rm=remove-item del=remove-item
  erase=remove-item rd=remove-item ri=remove-item rmdir=remove-item echo=write-output
  write=write-output pwd=get-location gl=get-location ni=new-item iwr=invoke-webrequest
  irm=invoke-restmethod iex=invoke-expression ps=get-process gps=get-process kill=stop-process
  spps=stop-process cls=clear-host clear=clear-host select=select-object where=where-object
  ?=where-object foreach=foreach-object %=foreach-object sort=sort-object`);

const OTHER = table(`
  ac=add-content clc=clear-content cli=clear-item clp=clear-itemproperty clv=clear-variable
  compare=compare-object diff=compare-object cvpa=convert-path epcsv=export-csv fl=format-list
  ft=format-table fw=format-wide fc=format-custom gal=get-alias gcm=get-command gcb=get-clipboard
  gcs=get-pscallstack gdr=get-psdrive ghy=get-history h=get-history history=get-history gi=get-item
  gin=get-computerinfo gip=get-ciminstance gjb=get-job gm=get-member gmo=get-module
  gp=get-itemproperty gpv=get-itempropertyvalue group=group-object gsn=get-pssession
  gsv=get-service gtz=get-timezone gu=get-unique gv=get-variable gwmi=get-wmiobject
  icm=invoke-command ihy=invoke-history r=invoke-history ii=invoke-item ipal=import-alias
  ipcsv=import-csv ipmo=import-module iwmi=invoke-wmimethod man=help md=mkdir measure=measure-object
  mount=new-psdrive mp=move-itemproperty nal=new-alias ndr=new-psdrive nmo=new-module
  nsn=new-pssession nv=new-variable ogv=out-gridview oh=out-host lp=out-printer popd=pop-location
  pushd=push-location rcjb=receive-job rdr=remove-psdrive ren=rename-item rni=rename-item
  rnp=rename-itemproperty rjb=remove-job rmo=remove-module rp=remove-itemproperty
  rsn=remove-pssession rv=remove-variable rvpa=resolve-path sajb=start-job sal=set-alias
  saps=start-process start=start-process sasv=start-service sbp=set-psbreakpoint scb=set-clipboard
  sc=set-content set=set-variable shcm=show-command si=set-item sleep=start-sleep sls=select-string
  sp=set-itemproperty spjb=stop-job spsv=stop-service sv=set-variable tee=tee-object
  wget=invoke-webrequest curl=invoke-webrequest wjb=wait-job`);

const STATEMENTS =
  /^(?:if|elseif|else|for|foreach|while|do|until|switch|function|filter|param|try|catch|finally|return|throw|begin|process|end|class|enum|using|trap)$/i;

const ALIASES = new Map<string, string[]>();
for (const [alias, name] of [...COMMON, ...OTHER]) {
  ALIASES.set(name, [...(ALIASES.get(name) ?? []), alias]);
}

/** Aliases of a lower-case cmdlet name. */
export const aliasesOf = (name: string): string[] => ALIASES.get(name) ?? [];

/** Replaces an alias in the first word. `text` is lower case. */
export function canonicalHead(text: string): { text: string; state: State } | undefined {
  const space = text.search(/\s/);
  const head = space < 0 ? text : text.slice(0, space);
  const rest = space < 0 ? '' : text.slice(space);
  const common = COMMON.get(head);
  if (common) return { text: common + rest, state: YES };
  const other = OTHER.get(head);
  if (other) return { text: other + rest, state: MAYBE };
  const bare = head.replace(/^[a-z0-9.]+\\(?=[a-z]+-[a-z]+$)/, '').replace(/\.exe$/, '');
  return bare === head ? undefined : { text: bare + rest, state: MAYBE };
}

class Unsafe extends Error {}

/** Splits a PowerShell command. Candidate texts are lower case because matching ignores case. */
export function parsePowerShell(command: string): ShellCommand {
  if (command.length > MAX_LENGTH) return { candidates: [], paths: [], safe: false };
  const parser = new PowerShellParser(command);
  let safe = true;
  try {
    parser.list(undefined, 0);
  } catch (error) {
    if (!(error instanceof Unsafe)) throw error;
    safe = false;
  }
  return { candidates: parser.candidates, paths: parser.tracker.paths, safe };
}

class PowerShellParser {
  candidates: Candidate[] = [];
  tracker = new PathTracker();
  private pos = 0;

  constructor(private readonly src: string) {}

  list(close: string | undefined, depth: number): void {
    if (depth > MAX_DEPTH) throw new Unsafe();
    const { src } = this;
    let words: Word[] = [];
    let redirect = false;
    let start = -1;
    const finish = () => {
      if (words.length > 0) {
        this.simple(words, depth, redirect ? src.slice(start, this.pos).trim() : undefined);
      }
      words = [];
      redirect = false;
      start = -1;
    };
    while (this.pos < src.length) {
      const c = src[this.pos] as string;
      const next = src[this.pos + 1];
      if (c === close) {
        finish();
        this.pos++;
        return;
      }
      if (c === ' ' || c === '\t' || c === '\r') {
        this.pos++;
      } else if (c === '`' && (next === '\n' || next === '\r')) {
        this.pos += src.startsWith('\r\n', this.pos + 1) ? 3 : 2;
      } else if (c === '#') {
        while (this.pos < src.length && src[this.pos] !== '\n') this.pos++;
      } else if (c === '<' && next === '#') {
        const end = src.indexOf('#>', this.pos + 2);
        if (end < 0) throw new Unsafe();
        this.pos = end + 2;
      } else if (c === '\n' || c === ';' || c === '|') {
        finish();
        this.pos += c === '|' && next === '|' ? 2 : 1;
      } else if (c === '&' && (next === '&' || words.length > 0)) {
        finish();
        this.pos += next === '&' ? 2 : 1;
      } else if (c === '&') {
        // Call operator: keep it as a word so the result stays uncertain.
        if (start < 0) start = this.pos;
        words.push({ start: this.pos, end: this.pos + 1, value: '&', dynamic: false });
        this.pos++;
      } else if (c === '>') {
        const previous = words[words.length - 1];
        if (previous?.end === this.pos && /^[\d*]$/.test(previous.value)) words.pop();
        redirect = true;
        this.pos += next === '>' ? 2 : 1;
        if (src[this.pos] === '&') {
          this.pos += 2;
          continue;
        }
        while (src[this.pos] === ' ' || src[this.pos] === '\t') this.pos++;
        const word = this.word(depth);
        if (!/^\$null$/i.test(word.value)) this.tracker.add(word, 'write');
      } else if (c === ')' || c === '}' || c === '<') {
        throw new Unsafe();
      } else {
        if (start < 0) start = this.pos;
        words.push(this.word(depth));
      }
    }
    if (close !== undefined) throw new Unsafe();
    finish();
  }

  private word(depth: number): Word {
    const { src } = this;
    const start = this.pos;
    let value = '';
    let dynamic = false;
    while (this.pos < src.length) {
      const c = src[this.pos] as string;
      const next = src[this.pos + 1];
      if (c === '@' && (next === '"' || next === "'")) {
        const end = src.indexOf(`\n${next}@`, this.pos + 2);
        if (end < 0) throw new Unsafe();
        if (next === '"' && src.slice(this.pos, end).includes('$(')) throw new Unsafe();
        value += '$';
        dynamic = true;
        this.pos = end + 3;
      } else if (c === "'") {
        this.pos++;
        for (;;) {
          const end = src.indexOf("'", this.pos);
          if (end < 0) throw new Unsafe();
          value += src.slice(this.pos, end);
          this.pos = end + 1;
          if (src[this.pos] !== "'") break;
          value += "'";
          this.pos++;
        }
      } else if (c === '"') {
        this.pos++;
        while (src[this.pos] !== '"' || src[this.pos + 1] === '"') {
          const d = src[this.pos];
          if (d === undefined) throw new Unsafe();
          if (d === '$' && src[this.pos + 1] === '(') {
            this.pos += 2;
            this.list(')', depth + 1);
            value += '$()';
            dynamic = true;
          } else if (d === '`' || d === '"') {
            value += src[this.pos + 1] ?? '';
            this.pos += 2;
          } else {
            if (d === '$') dynamic = true;
            value += d;
            this.pos++;
          }
        }
        this.pos++;
      } else if (c === '(' || c === '{') {
        this.pos++;
        this.list(c === '(' ? ')' : '}', depth + 1);
        value += '$()';
        dynamic = true;
      } else if (c === '`') {
        if (next === undefined || next === '\n' || next === '\r') break;
        value += next;
        this.pos += 2;
      } else if (/[\s;|&)}<>]/.test(c)) {
        break;
      } else {
        if (c === '$' || c === '*' || c === '?') dynamic = true;
        value += c;
        this.pos++;
      }
    }
    if (this.pos === start) throw new Unsafe();
    return { start, end: this.pos, value, dynamic };
  }

  private simple(words: Word[], depth: number, withRedirect: string | undefined): void {
    // Commands inside blocks and expressions are checked, but how is not documented.
    let state: State = depth > 0 ? MAYBE : YES;
    let at = 0;
    const value = (index: number) => words[index]?.value ?? '';
    if (STATEMENTS.test(value(0))) {
      state = MAYBE;
      if (/^(?:return|else|do|try|finally)$/i.test(value(0)) && words.length > 1) {
        this.add(words, 1, MAYBE);
      }
    }
    if (value(0).startsWith('$') && /^[-+*/]?=$/.test(value(1)) && words.length > 2) {
      at = 2;
      state = MAYBE;
    } else if (/^\$[\w:]+=./.test(value(0))) {
      const text = new WordText(this.src, words).from(0).slice(value(0).indexOf('=') + 1);
      this.push(text, MAYBE);
    }
    if ((value(at) === '&' || value(at) === '.') && words.length > at + 1) {
      at++;
      state = MAYBE;
    }
    this.add(words, at, state);
    if (withRedirect !== undefined) this.push(withRedirect, state, MAYBE);
    this.tracker.command(words.slice(at));
  }

  private add(words: Word[], from: number, state: State): void {
    const joined = new WordText(this.src, words);
    const text = joined.from(from);
    const plain = joined.plainFrom(from);
    this.push(text, state);
    if (plain !== text) this.push(plain, MAYBE);
  }

  private push(text: string, state: State, wildcard: State = state): void {
    const lower = text.toLowerCase();
    this.candidates.push(candidate(lower, state, state, wildcard, wildcard));
    const canonical = canonicalHead(lower);
    if (canonical) {
      const best = weaker(state, canonical.state);
      this.candidates.push(
        candidate(canonical.text, best, best, weaker(wildcard, best), weaker(wildcard, best)),
      );
    }
  }
}
