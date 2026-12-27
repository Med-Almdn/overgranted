import { quoteStates, wordEnd, wordsFrom } from './words.js';

const MARK = '[hidden]';

/** Formats that identify themselves. The whole match is hidden. */
const TOKENS: RegExp[] = [
  // Private key blocks, including ones cut off before the END line.
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /AGE-SECRET-KEY-[A-Z0-9]{20,}/g,
  // GitHub and GitLab
  /gh[pousr]_[A-Za-z0-9]{16,}/g,
  /github_pat_\w{20,}/g,
  /gl(?:pat|ptt|dt|rt|cbt|ft|soat|imt|oas|agent)-[\w-]{16,}/g,
  // Anthropic, OpenAI and other AI services
  /sk-(?:ant|proj|svcacct|admin|or)-[\w-]{8,}/g,
  /(?<![A-Za-z0-9])sk-(?=[\w-]{0,200}[A-Z0-9])[\w-]{16,}/g,
  /(?<![A-Za-z0-9])(?:hf|gsk|r8|xai|pplx|tvly)[_-][A-Za-z0-9]{20,}/g,
  // AWS and Google
  /(?<![A-Za-z0-9])(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}/g,
  /AIza[\w-]{30,}/g,
  /ya29\.[\w-]{10,}/g,
  /GOCSPX-[\w-]{16,}/g,
  // Slack, Discord, Telegram
  /xox[a-z]-[\w-]{8,}/g,
  /xapp-[\w-]{8,}/g,
  /(?<=hooks\.slack\.com\/(?:services|workflows|triggers)\/)[\w/-]+/g,
  /(?<=discord(?:app)?\.com\/api\/webhooks\/)[\w/-]+/g,
  /(?<!\d)\d{8,10}:[\w-]{35}/g,
  // Payments, packages, hosting, mail
  /(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /whsec_[A-Za-z0-9+/=]{16,}/g,
  /npm_[A-Za-z0-9]{20,}/g,
  /pypi-[\w-]{30,}/g,
  /(?:dop|doo|dor)_v1_[a-f0-9]{20,}/g,
  /dckr_(?:pat|oat)_[\w-]{16,}/g,
  /(?:shpat|shpss|shpca|shppa)_[A-Za-z0-9]{16,}/g,
  /(?:lin_api|glsa|sbp|ntn)_[\w-]{20,}/g,
  /(?<![\w-])SG\.[\w-]{16,}\.[\w-]{16,}/g,
  // JWT
  /(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g,
];

const PASSWORD =
  'password|passwd|passphrase|pwd|(?<!by|com|tres|sur)pass(?=["\'\\]]{0,3}=)|(?<=[_-])(?:pass|pw)';
const KEY =
  'secret|token|credentials?|authorization|api[_-]?key|access[_-]?key|private[_-]?key|encryption[_-]?key|signing[_-]?key|account[_-]?key|(?<=[_-])(?:key|auth(?!or))|session[_-]?id';
const NAME = `(${PASSWORD}|${KEY})([\\w-]{0,40})`;
const FLAG_NAME =
  '(password|passwd|passphrase|pass|pwd|pw|secret|token|credentials?|api-?key|access-?key|private-?key)';

type Range = [start: number, end: number];

const LAST_NAME = new RegExp(`(?:${PASSWORD}|${KEY})(?=\\d*$)`, 'gi');
/** The word a setting name ends with: SECRET_ACCESS_KEY is a key, TOKEN_LIMIT is nothing. */
const lastName = (name: string) => name.match(LAST_NAME)?.at(-1)?.toLowerCase();

interface Rule {
  /** Ends right before the value. */
  head: RegExp;
  /** Only for texts that mention this program or word. */
  program?: Pick<RegExp, 'test'>;
  /** Which parts to hide. Default: the shell word after the head. */
  find?: (text: string, start: number, outer: string, strict: boolean) => Range[];
  /** Leaves ordinary text alone. */
  skip?: (match: RegExpExecArray, value: string) => boolean;
  /** True if this is clearly a stored secret. Without it, the text is hidden but not reported. */
  sure?: (match: RegExpExecArray, value: string) => boolean;
}

const isPath = (value: string) => /^(?:[~.]{0,2}\/|[A-Za-z]:[\\/])/.test(value);
const isPort = (value: string) => /^\d{1,5}(?::\d{1,5})+$/.test(value);
/** Words that stand for a value in code, searches and examples. */
const PLACEHOLDER =
  /^(?:yes|string|str|number|int|boolean|bool|any|text|required|optional|x{3,}|\.{3,}|\*+|<.*|your[\w-]*|change-?me|example)\W*$/i;
const literal = (value: string) => value.length >= 3 && !PLACEHOLDER.test(value);
/** Names such as my-secret-v2 or expired1, addresses and file names. */
const NAME_LIKE =
  /^[a-z]+\d{0,3}(?:[-_.:/][a-z]*\d{0,3})*$|^\w+:\/\/|^[\w./-]+\.(?:json|ya?ml|toml|env|txt|pem|key|crt|[cm]?[jt]sx?|py|sh|md|xml|ini|cfg|conf)$/i;
/** Looks like a key rather than a word. */
const keyLike = (value: string) =>
  value.length >= 8 &&
  literal(value) &&
  /\d/.test(value) &&
  /[a-z]/i.test(value) &&
  !isPath(value) &&
  !NAME_LIKE.test(value);
/** Code such as password=input() or password=args.password. */
const isCode = (value: string) => /^[a-z_]\w*(?:\.[a-z_]\w*|\[|\()/i.test(value);
/** Keys that identify something instead of protecting it. */
const HARMLESS_KEY = /(?:cache|primary|foreign|sort|partition|pub|public|host|group|object)[_-]?$/i;
const always = (_match: RegExpExecArray, value: string) => literal(value);
const sureKey = (_match: RegExpExecArray, value: string) => keyLike(value);

/** The part after the first match of a separator inside a word, without a closing quote. */
function after(text: string, [start, end]: Range, separator: string): Range[] {
  const at = text.slice(start, end).indexOf(separator);
  if (at < 0) return [];
  const quote = /^["']/.exec(text.slice(start, end))?.[0];
  const last = quote && end - start > 1 && text[end - 1] === quote ? end - 1 : end;
  return [[start + at + separator.length, last]];
}

/** sudo reads the password from its input only with its own -S flag. */
const SUDO_INPUT =
  /\bsudo(?:[ \t]+-(?:[a-zA-Z]*[ughpCTDR][ \t]+[^\s-]\S{0,60}|[a-zA-Z]+)){0,5}?[ \t]+(?:-[a-zA-Z]*S[a-zA-Z]*|--stdin)(?!\S)/;
const CLEAR_INPUT =
  /(?:pass(?:word|phrase)?|token)-(?:stdin|fd)\b|--with-token\b|\bchpasswd\b|\|[ \t]*(?:sudo[ \t]+)?passwd\b|\bsecrets?[ \t]+(?:set|put|add|versions[ \t]+add)\b|ConvertTo-SecureString/i;
const POSSIBLE_INPUT =
  /\b(?:docker|podman|npm|gh|glab|az|helm|oc|vault|op)\b[^|\n]{0,60}\blogin\b|\b(?:gh|wrangler|vercel|kubectl|fly|flyctl|gcloud|docker)\b[^|\n]{0,60}\bsecrets?\b/i;
const surelyInput = (text: string) => SUDO_INPUT.test(text) || CLEAR_INPUT.test(text);
/** Programs that take a password as input. */
const PASSWORD_INPUT = { test: (text: string) => surelyInput(text) || POSSIBLE_INPUT.test(text) };

const RULES: Rule[] = [
  {
    head: new RegExp(
      `${NAME}["'\`\\\\\\]]{0,4}([ \\t]{0,8}(?:=>|:=|={1,3}|:)[ \\t]{0,8})(?:(?:bearer|basic|token|digest|apikey)[ \\t]+)?`,
      'gi',
    ),
    skip: ([, name = '', suffix = ''], value) => {
      if (/^pwd$/i.test(name)) return isPath(value);
      if (!/^token$/i.test(name)) return false;
      return (
        /^i[sz]/i.test(suffix) ||
        (/^(?:s|[_-]?count|[_-]?limit)/i.test(suffix) && /^\d{1,9}\W*$/.test(value))
      );
    },
    sure: ({ 1: name = '', 2: suffix = '', 3: separator = '', index, input }, value) => {
      const last = lastName(`_${name}${suffix}`);
      if (!last || /^session/.test(last) || isCode(value)) return false;
      if (last === 'authorization') {
        return value.length >= 6 && literal(value) && !/^(?:test|dummy|fake|mock)/i.test(value);
      }
      if (last === 'key' && HARMLESS_KEY.test(input.slice(Math.max(0, index - 20), index))) {
        return false;
      }
      if (last === 'key' || last === 'auth') return value.length >= 16 && keyLike(value);
      const assigned = separator === '=' || /^\s+=\s+$/.test(separator);
      return /^(?:pass|pw)/.test(last) && assigned ? literal(value) : keyLike(value);
    },
  },
  {
    head: /(?<![A-Za-z])(?:key|pin)=/gi,
    skip: (_match, value) => isPath(value) || /\.[a-z]{2,5}$/i.test(value),
  },
  {
    head: new RegExp(
      `(?<![\\w-])--?(?!-?no-)[\\w-]{0,40}?${FLAG_NAME}(?![\\w-]*-(?:stdin|file|path|type|name|id|limit|count|budget|size|length|ttl)\\b)([\\w-]{0,40})[ \\t]+`,
      'gi',
    ),
    skip: ([, name = '', suffix = ''], value) =>
      /^(?:-|id=)/.test(value) ||
      (/^token$/i.test(name) && /^s/i.test(suffix) && /^\d+\W*$/.test(value)),
    sure: ([, name = '', suffix = ''], value) => {
      const last = lastName(`_${name}${suffix}`);
      if (!last) return false;
      // Test runners have a --pass switch, so that name alone needs a value that looks like a key.
      if (/^pass$/i.test(name)) return keyLike(value) || /^pass:.{3}/.test(value);
      return /^(?:pass|pw)/.test(last) ? literal(value) : keyLike(value);
    },
  },
  // Windows style: cmdkey /pass:X
  { head: /(?<!\S)\/(?:pass|password|pwd|pw):/gi, sure: always },
  { head: /(?<!\S)\/rp[ \t]+/gi, program: /\bschtasks\b/i, sure: always },
  // Settings commands: npm config set //host/:_authToken X, setx API_KEY X
  {
    head: /\bset(?:x|env)?[ \t]+(?:-[\w-]+[ \t]+){0,3}[^\s"'=]{0,120}?(?:password|passwd|secret|token|key)[\w-]{0,40}[ \t]+/gi,
    skip: (_match, value) => value.startsWith('-'),
    sure: ([head], value) => {
      const last = lastName(head.trim());
      return last !== undefined && !/^signing/.test(last) && keyLike(value);
    },
  },
  {
    head: /\bSetEnvironmentVariable\([ \t]*["'][^"'\n]{0,80}?(?:pass|pwd|secret|token|key|credential)[^"'\n]{0,40}["'][ \t]*,[ \t]*/gi,
    sure: sureKey,
  },
  { head: /\bsecrets?[ \t]+set[ \t]+[\w-]{1,80}=/gi, sure: sureKey },
  {
    head: /(?<!\S)(?:--body|-b)[ \t=]*/g,
    program: /\bsecret[ \t]+set\b/,
    sure: always,
  },
  { head: /(?<!\S)--value[ \t=]+/g, program: /\bput-parameter\b|\bkeyvault\b/ },
  {
    head: /\bvault[ \t]+(?:kv[ \t]+)?(?:put|write|patch)[ \t]+/g,
    find: (text, start, outer) =>
      wordsFrom(text, start, outer)
        .filter(([from]) => text[from] !== '-')
        .flatMap((word) => after(text, word, '='))
        .filter(([from]) => text[from] !== '@'),
    sure: sureKey,
  },
  // PowerShell. Switches may stand before the value.
  { head: /\bConvertTo-SecureString(?:[ \t]+-\w+(?::\S+)?){0,6}[ \t]+/gi, sure: always },
  // Accounts
  {
    head: /\bnet1?(?:\.exe)?[ \t]+user[ \t]+(?:\/\S+[ \t]+){0,4}(?:"[^"\n]{0,100}"|[^\s/"]\S{0,100})[ \t]+/gi,
    skip: (_match, value) => value.startsWith('/'),
    sure: always,
  },
  {
    head: /\bhtpasswd[ \t]+(?=[^\n|;]{0,80}?-\w*b)(?:-\w+[ \t]+(?:\d+[ \t]+)?){1,4}/g,
    find: (text, start, outer) => wordsFrom(text, start, outer).slice(1).slice(-1),
    sure: always,
  },
  { head: /\bsshpass[ \t]+(?:-[a-oq-z]\S*[ \t]+){0,4}-p[ \t]*/g, sure: always },
  // Passwords piped or fed into a program
  {
    head: /\b(?:echo|printf|Write-Output)[ \t]+/gi,
    program: PASSWORD_INPUT,
    find: (text, start, outer, strict) => {
      const words = wordsFrom(text, start, outer);
      const end = words.at(-1)?.[1] ?? start;
      const rest = text.slice(end, end + 300).split(/\n|;|&&|\|\|/)[0] ?? '';
      if (!/^[ \t]*\|/.test(rest)) return [];
      if (!(strict ? surelyInput(rest) : PASSWORD_INPUT.test(rest))) return [];
      return words.filter(([a, b]) => !/^(?:-\w+|["']?(?:%s|\\n)+["']?)$/.test(text.slice(a, b)));
    },
    sure: always,
  },
  {
    head: /<<<[ \t]*/g,
    program: PASSWORD_INPUT,
    sure: ({ index, input }, value) =>
      literal(value) && surelyInput(input.slice(Math.max(0, index - 300), index)),
  },
  // Short flags mean a password only for certain programs.
  {
    head: /(?<!\S)(?:-[a-zA-Z#]{0,8}u|-U|--user|--proxy-user)[ \t=]*/g,
    program: /\bcurl\b/,
    find: (text, start, outer) => {
      const end = wordEnd(text, start, outer);
      return isPort(text.slice(start, end)) ? [] : after(text, [start, end], ':');
    },
    sure: always,
  },
  {
    head: /(?<!\S)(?:-a|--auth)[ \t=]+/g,
    program: /(?<![\w:/.])(?:https?|xh)[ \t]/,
    find: (text, start, outer) => after(text, [start, wordEnd(text, start, outer)], ':'),
    sure: always,
  },
  {
    head: /(?<!\S)(?:-[a-zA-Z#]{0,8}b|--cookie)[ \t=]*/g,
    program: /\bcurl\b/,
    skip: (_match, value) => !value.includes('='),
    sure: sureKey,
  },
  {
    head: /(?<!\S)-p(?=\S)/g,
    program: /\b(?:mysql\w*|mariadb[\w-]*|7za?|rar|unrar)\b/,
    skip: (_match, value) => isPort(value),
    sure: always,
  },
  {
    head: /(?<!\S)-p[ \t]+/g,
    program: /(?<!\bgh auth )\blogin\b|\bmongo\w*\b/,
    skip: (_match, value) => isPort(value) || /^\d{1,5}$/.test(value),
    sure: ({ index, input }, value) =>
      literal(value) &&
      /\b(?:docker|podman|nerdctl|buildah|skopeo|crane|helm|oc|az|mongo\w*)\b/.test(
        input.slice(Math.max(0, index - 300), index),
      ),
  },
  {
    head: /(?<!\S)-P[ \t]*/g,
    program: /\b(?:sqlcmd|bcp|zip|unzip|mosquitto_\w+)\b/,
    sure: always,
  },
  { head: /(?<!\S)-a[ \t]+/g, program: /\bredis-cli\b/, sure: always },
  {
    head: /(?<!\S)-w[ \t]+/g,
    program: /\bldap(?:search|modify|add|delete|whoami|passwd|compare)\b/,
    sure: always,
  },
  {
    head: /(?<!\S)-U[ \t]*/g,
    program: /\bsmbclient\b/,
    find: (text, start, outer) => after(text, [start, wordEnd(text, start, outer)], '%'),
    sure: always,
  },
];

const QUERY =
  /([?&](?:key|sig|signature|code|auth|pass|pw|x-amz-(?:signature|credential|security-token)|x-goog-signature)=)([^&\s"'`#)]+)/gi;
const COOKIE = /(\bcookie["']?[ \t]*[:=][ \t]*["']?)([^"'\r\n]+)/gi;
const BEARER = /(\bbearer[ \t]+)([\w.~+/=-]{8,})/gi;
const BASIC = /(\bbasic[ \t]+)([A-Za-z0-9+/]{6,}={0,2})/gi;
/** Connection strings: the value runs to the semicolon, spaces included. */
const CONNECTION =
  /((?:password|pwd|accountkey|sharedaccesskey)[ \t]*=[ \t]*)([^;"'\r\n]{1,400})/gi;
const PIPED_STRING = /("[^"\n]{1,200}"|'[^'\n]{1,200}')(?=[ \t]*\|[ \t]*ConvertTo-SecureString)/gi;
const HEREDOC_INPUT =
  /(-stdin\b[^\n]{0,200}?<<-?[ \t]*["']?([A-Za-z_]\w{0,40})["']?[^\n]{0,200}\n)([\s\S]{1,4000}?)(?=\n[ \t]*\2\b)/g;

const URL_LOGIN = /(:\/\/[^\s/?#:@"'`]*:)([^\s/?#"'`]+)(?=@)/g;
/** Unusual passwords with / ? or #. Not the port in http://localhost:3000/@vite. */
const URL_LOGIN_WITH_SLASH =
  /(:\/\/[^\s/?#:@"'`]{0,200}:)(?!(?:\d{1,5}|\$\{?\w+\}?)[/?#])([^\s"'`@]{1,256})(?=@)/g;
const URL_TOKEN = /(:\/\/)(?=[^\s/:@"'`]{0,200}\d)([^\s/:@"'`]{16,})(?=@)/g;

/** Wildcards, variables and code references are not secrets. */
const NOT_SECRET =
  /^(?:|[*:.)\]}>,]+|\$\{?(?:env:)?\w+\}?[)\]},]*|\$\(.*|%\w+%|\{\{.*|(?:process\.env|import\.meta|os\.environ|os\.getenv)\b.*|(?:true|false|null|undefined|none)[)\]},]*|\[hidden\](?!\w).*)$/is;
/** A command that spells the value out, such as $(echo X). */
const SPELLED_OUT =
  /^\$\(.*(?:\b(?:echo|printf|write-output)[ \t]+(?:-\w+[ \t]+)*(?!["']?\$)\S|<<<)/is;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Splits a word into its quotes and what they hold. */
function unquote(value: string): { open: string; inner: string; close: string } {
  const open = /^\\{0,3}["'`]/.exec(value)?.[0] ?? '';
  const closed = open !== '' && value.length >= open.length * 2 && value.endsWith(open);
  const inner = value.slice(open.length, closed ? -open.length : undefined);
  return { open, inner, close: closed ? open : '' };
}

const isHarmless = (value: string) =>
  value.length <= 1000 && NOT_SECRET.test(value) && !SPELLED_OUT.test(value);

function hideValue(value: string): string {
  const { open, inner, close } = unquote(value);
  return isHarmless(inner) ? value : `${open}${MARK}${close}`;
}

const hideSecond = (_all: string, before: string, value: string) => before + hideValue(value);

/** True if the program stands before the flag in the same command. */
function sameCommand(text: string, at: number, program: Pick<RegExp, 'test'>): boolean {
  const before = text.slice(Math.max(0, at - 500), at);
  return program.test(before.split(/[;|&\n]/).at(-1) ?? '');
}

function applyRule(text: string, rule: Rule, strict: boolean, states: () => string[]): string {
  const { head, program, find, skip, sure } = rule;
  if (strict && !sure) return text;
  if (program && !program.test(text)) return text;
  let result = '';
  let done = 0;
  head.lastIndex = 0;
  for (let match = head.exec(text); match; match = head.exec(text)) {
    const start = head.lastIndex;
    const outer = states()[start] ?? '';
    const ranges = find
      ? find(text, start, outer, strict)
      : [[start, wordEnd(text, start, outer)] as Range];
    for (const [from, to] of ranges) {
      if (from < done || to <= from) continue;
      const value = text.slice(from, to);
      const { inner } = unquote(value);
      if (skip?.(match, inner)) continue;
      if (strict && inner.startsWith('$')) continue;
      if (strict && !sure?.(match, inner)) continue;
      // Input rules carry the program after the value.
      if (strict && program && !PASSWORD_INPUT_RULES.has(rule)) {
        if (!sameCommand(text, match.index, program)) continue;
      }
      const hidden = hideValue(value);
      if (hidden === value) continue;
      result += text.slice(done, from) + hidden;
      done = to;
      head.lastIndex = to;
    }
  }
  return done === 0 ? text : result + text.slice(done);
}

const PASSWORD_INPUT_RULES = new Set(RULES.filter(({ head }) => /echo/.test(head.source)));

/** Share of neighbours that jump between character classes. Words score low, random text high. */
function looksRandom(text: string): boolean {
  let jumps = 0;
  let previous = '';
  for (const char of text) {
    const kind = /[a-z]/.test(char) ? 'a' : /[A-Z]/.test(char) ? 'A' : /\d/.test(char) ? '0' : '';
    // A capital followed by a small letter is how ordinary names start.
    if (kind && previous && kind !== previous && !(previous === 'A' && kind === 'a')) jumps++;
    previous = kind;
  }
  return text.length >= 20 && jumps >= 5 && jumps / text.length >= 0.22;
}

function isHex(text: string): boolean {
  return /^[0-9a-f]+$/i.test(text) && /\d/.test(text) && /[a-f]/i.test(text);
}

const GIT_READS = new Set(
  'checkout switch show diff log reset revert cherry-pick rebase merge branch tag bisect rev-parse rev-list cat-file merge-base describe blame worktree fetch archive format-patch ls-tree name-rev'.split(
    ' ',
  ),
);

/** A commit id right after a Git command, in a commit link, or an image digest. */
function isCommitId(text: string, start: number): boolean {
  const before = text.slice(Math.max(0, start - 300), start);
  if (/@sha256:$/.test(before)) return true;
  if (/:\/\/[^\s"']*\/(?:commits?|tree|blob|compare)\/$/.test(before)) return true;
  const words = (before.split(/[;|&\n("'`]/).at(-1) ?? '').trim().split(/\s+/);
  const git = words.lastIndexOf('git');
  if (git < 0) return false;
  let i = git + 1;
  while (words[i] === '-C' || words[i] === '-c') i += 2;
  if (!GIT_READS.has(words[i] ?? '')) return false;
  return words.slice(i + 1).every((word) => /^-[\w-]*$|^[0-9a-f.^~]{7,}$/i.test(word));
}

function hideRandom(text: string): string {
  const isSecret = (part: string, at: number) => {
    const rest = part.replace(UUID, '');
    if (isHex(rest)) {
      if (rest.length < 20) return false;
      return !((rest.length === 40 || rest.length === 64) && isCommitId(text, at));
    }
    return looksRandom(rest) || rest.split(/[_-]/).some((p) => !isHex(p) && looksRandom(p));
  };
  return text.replace(/[A-Za-z0-9_+/-]{20,}={0,2}/g, (run, offset: number) => {
    if (!run.includes('/')) return isSecret(run, offset) ? MARK : run;
    const parts = run.split('/');
    // Base64 contains slashes too, so judge the whole run unless a part is a known hash or id.
    const plain = parts.some((p) => isHex(p) || p.search(UUID) >= 0);
    if (!plain && looksRandom(run)) return MARK;
    let at = offset;
    return parts
      .map((p) => {
        const shown = isSecret(p, at) ? MARK : p;
        at += p.length + 1;
        return shown;
      })
      .join('/');
  });
}

const SEARCH_PROGRAM =
  /(?<![\w.-])(?:[efz]?grep|rg|ag|ack|findstr|select-string|sls|sed|awk|jq)(?:\.exe)?[ \t]+/gi;
const FILTER_FLAG =
  /(?<!\S)--(?:grep|filter|match|testNamePattern|test-name-pattern|query|jq|selector)[ \t=]+/gi;
const SHORT_FILTER_FLAG = /(?<!\S)-(?:k|t|m|am|g|S|G)[ \t=]*(?=[^\s-])/g;
const HAS_SHORT_FILTERS = /\b(?:pytest|jest|vitest|mocha|playwright|git)\b/;

/** Drops search patterns, test filters and commit messages. They name settings, not values. */
function withoutSearches(text: string): string {
  const states = quoteStates(text);
  const dropped: Range[] = [];
  const drop = (head: RegExp, all: boolean, when?: RegExp) => {
    head.lastIndex = 0;
    for (let match = head.exec(text); match; match = head.exec(text)) {
      const start = head.lastIndex;
      if (when && !sameCommand(text, match.index, when)) continue;
      const outer = states[start] ?? '';
      const end = all
        ? (wordsFrom(text, start, outer).at(-1)?.[1] ?? start)
        : wordEnd(text, start, outer);
      if (end <= start) continue;
      dropped.push([start, end]);
      head.lastIndex = end;
    }
  };
  drop(SEARCH_PROGRAM, true);
  drop(FILTER_FLAG, false);
  drop(SHORT_FILTER_FLAG, false, HAS_SHORT_FILTERS);
  let result = '';
  let done = 0;
  for (const [start, end] of dropped.sort((a, b) => a[0] - b[0])) {
    if (start > done) result += text.slice(done, start);
    done = Math.max(done, end);
  }
  return result + text.slice(done);
}

function apply(input: string, strict: boolean): string {
  let text = input;
  for (const token of TOKENS) text = text.replace(token, MARK);
  text = text
    .replace(URL_LOGIN, hideSecond)
    .replace(BEARER, (all, before: string, value: string) =>
      /^(?:authentication|authorization)$/i.test(value) || (strict && !keyLike(value))
        ? all
        : before + MARK,
    )
    .replace(BASIC, (all, before: string, value: string) =>
      /^[\x20-\x7e]*:[\x20-\x7e]*$/.test(Buffer.from(value, 'base64').toString('latin1'))
        ? before + MARK
        : all,
    );
  if (!strict) {
    text = text
      .replace(URL_LOGIN_WITH_SLASH, hideSecond)
      .replace(URL_TOKEN, hideSecond)
      .replace(COOKIE, hideSecond)
      .replace(QUERY, hideSecond)
      .replace(PIPED_STRING, (value) => hideValue(value))
      .replace(HEREDOC_INPUT, (_all, before: string) => before + MARK)
      .replace(CONNECTION, (all, before: string, value: string, offset: number, whole: string) => {
        const inList = /=[^;=]*;\s*$/.test(whole.slice(Math.max(0, offset - 200), offset));
        const rest = whole.slice(offset + all.length, offset + all.length + 80);
        const ends = /^;\s*(?:$|["']|[\w ]+=)/.test(rest);
        // Upper case is a shell variable, where the value stops at the space.
        return inList || (ends && !/^[A-Z]/.test(before.slice(1)))
          ? before + hideValue(value)
          : all;
      });
  }
  for (const rule of RULES) {
    // Positions move when text is hidden, so quotes are worked out again for each rule.
    let states: string[] | undefined;
    const current = text;
    text = applyRule(current, rule, strict, () => {
      states ??= quoteStates(current);
      return states;
    });
  }
  return strict ? text : hideRandom(text);
}

/** Hides anything that may be a secret. Remove control characters first. */
export function redact(text: string): string {
  let current = text;
  // Hiding one part can expose another, so repeat until nothing changes.
  for (let pass = 0; pass < 10; pass++) {
    const next = apply(current, false);
    if (next === current) break;
    current = next;
  }
  return current;
}

/**
 * True only for clear secrets: known token formats, login headers, passwords in URLs and plain
 * password assignments. Stricter than redact(), because it accuses instead of hiding.
 */
export function containsSecret(text: string): boolean {
  const known = TOKENS.reduce((rest, token) => rest.replace(token, MARK), text);
  if (known !== text) return true;
  const rest = withoutSearches(text);
  return apply(rest, true) !== rest;
}
