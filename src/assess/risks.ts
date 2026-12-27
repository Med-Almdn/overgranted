import type { Rule } from '../types.js';
import { type Command, isShell, parseCommands } from './command.js';
import { sensitiveInCommand, sensitiveKind } from './sensitive.js';

export interface ParsedRule {
  tool: string;
  /** Text inside the brackets, with the old `:*` ending written as ` *`. */
  spec?: string;
}

/** Every rule is compared with every other one, so the result is kept. */
const parsed = new Map<string, ParsedRule>();

export function parseRule(raw: string): ParsedRule {
  let result = parsed.get(raw);
  if (!result) {
    if (parsed.size > 20_000) parsed.clear();
    result = parse(raw);
    parsed.set(raw, result);
  }
  return result;
}

function parse(raw: string): ParsedRule {
  const text = raw.trim();
  const open = text.indexOf('(');
  if (open < 0 || !text.endsWith(')')) return { tool: text };
  const spec = text
    .slice(open + 1, -1)
    .trim()
    .replace(/:\*$/, ' *');
  return { tool: text.slice(0, open).trim(), spec };
}

const isShellTool = (tool: string) => tool === 'Bash' || tool === 'PowerShell';

/** True for Bash, Bash(*), Bash(:*) and the same for PowerShell. */
export function allowsAnyCommand({ tool, spec }: ParsedRule): boolean {
  return isShellTool(tool) && (spec === undefined || /^[*\s]*$/.test(spec));
}

/** What a risky rule allows. Completes "This rule lets Claude ...". */
export interface Risk {
  what: string;
  /** Has a wildcard or covers a whole tool. */
  broad: boolean;
  /** `ask` where removing the rule would not make Claude ask. */
  better: 'remove' | 'ask';
  /** Set when the rule covers every file. */
  files?: 'read' | 'edit';
  /** As powerful as allowing any command. */
  anyCode?: boolean;
}

const DELETE = 'delete files or resources';
const FORCE_PUSH = 'force push over shared Git history';
const PUBLISH = 'publish packages or releases';
const DEPLOY = 'deploy or change live systems';
const SEND = 'send messages for you';
const PAY = 'make or change payments';
const ACCESS = 'change who has access';
const DATABASE = 'delete or change database data';
const CREDENTIALS = 'read passwords or keys';
const ANY_CODE = 'run almost any command';
const SEND_DATA = 'send data to any website';
const SEND_FILES = 'send files to other computers';
const MERGE = 'merge code into shared branches';
const BROWSER = 'run code in a web browser';
const CHANGE_SETUP = 'change its own settings or your startup files';
const CHANGE_FILES = 'change any file on this computer';
const READ_FILES = 'read any file on this computer';

interface CommandRisk {
  what: string;
  programs: string;
  /** Must match the arguments. Without it, the program itself is risky. */
  args?: RegExp;
  /** `program *` alone is too common to flag. */
  allowBroad?: true;
}

/** First match wins. Arguments are joined with single spaces. */
const COMMAND_RISKS: CommandRisk[] = [
  // Force pushing and Git. A wildcard after `push` also accepts --force.
  { what: FORCE_PUSH, programs: 'git', args: /\bpush\b.*(?:\*|--force|--mirror| -f\b| \+)/ },
  {
    what: DELETE,
    programs: 'git',
    args: /\b(?:clean\b.*(?:\*|-\w*f)|reset\b.*(?:\*|--hard)|push\b.*(?:--delete| -d\b| :)|branch\b.* -D\b)/,
  },
  { what: CREDENTIALS, programs: 'git', args: /\bcredential\b.*\bfill\b/ },
  // Publishing
  { what: PUBLISH, programs: 'npm pnpm yarn bun', args: /\b(?:un)?publish\b/ },
  {
    what: PUBLISH,
    programs: 'cargo poetry uv vsce ovsx lerna',
    args: /\bpublish\b/,
    allowBroad: true,
  },
  { what: PUBLISH, programs: 'twine', args: /\bupload\b/ },
  { what: PUBLISH, programs: 'gem helm docker podman', args: /\bpush\b/ },
  { what: PUBLISH, programs: 'dotnet nuget', args: /\bpush\b/, allowBroad: true },
  { what: PUBLISH, programs: 'gh glab', args: /\brelease (?:create|upload|\*)/ },
  // GitHub command line
  { what: DELETE, programs: 'gh glab', args: /\bdelete\b|\brepo \*|-X DELETE|\bapi \*/ },
  { what: MERGE, programs: 'gh glab', args: /\b(?:pr|mr) (?:merge\b|\*)/ },
  { what: CREDENTIALS, programs: 'gh glab', args: /\bauth (?:token|\*)/ },
  { what: ACCESS, programs: 'gh glab', args: /\b(?:secret (?:set|\*)|repo edit|ssh-key add)/ },
  { what: SEND, programs: 'gh glab', args: /\b(?:issue|pr|mr) (?:comment|review|note)\b/ },
  // Deleting
  { what: DELETE, programs: 'rm rmdir unlink shred srm del erase rd ri remove-item' },
  { what: DELETE, programs: 'mkfs dd diskpart format format-volume clear-disk wipefs' },
  { what: DELETE, programs: 'find', args: /-delete\b|-exec\w* (?:\S*\/)?rm\b/, allowBroad: true },
  { what: DELETE, programs: 'docker podman', args: /\b(?:rmi?|prune|down\b.*(?:-v|--volumes))\b/ },
  { what: DELETE, programs: 'curl', args: /(?:-X ?|--request[ =])DELETE\b/, allowBroad: true },
  // Deploying
  { what: DELETE, programs: 'kubectl oc', args: /\bdelete\b/ },
  { what: CREDENTIALS, programs: 'kubectl oc', args: /\bget secrets?\b/ },
  { what: ACCESS, programs: 'kubectl oc', args: /\bcreate \w*role/ },
  {
    what: DEPLOY,
    programs: 'kubectl oc',
    args: /\b(?:apply|replace|patch|scale|rollout|create)\b/,
  },
  { what: DEPLOY, programs: 'terraform tofu pulumi', args: /\b(?:apply|destroy|up)\b/ },
  { what: DEPLOY, programs: 'helm', args: /\b(?:install|upgrade|uninstall|rollback)\b/ },
  {
    what: DEPLOY,
    programs:
      'vercel netlify wrangler firebase fly flyctl serverless sls cdk eb railway heroku sam',
    args: /^$|^--prod|\b(?:deploy|destroy|publish|up|--prod)\b/,
  },
  { what: DEPLOY, programs: 'ansible-playbook' },
  {
    what: DEPLOY,
    programs: 'npm pnpm yarn bun make just',
    args: /^(?:run )?deploy\b/,
    allowBroad: true,
  },
  // Cloud command lines
  { what: ACCESS, programs: 'aws', args: /\biam\b/ },
  { what: ACCESS, programs: 'gcloud az', args: /\biam\b|\bset-iam-policy\b|\brole assignment\b/ },
  {
    what: CREDENTIALS,
    programs: 'aws gcloud az',
    args: /\b(?:secretsmanager|secrets|keyvault|get-parameters?|configure get|print-access-token|get-access-token)\b/,
  },
  { what: DELETE, programs: 'aws', args: /\b(?:delete|terminate)-|\bs3 (?:rm|rb|\*)|--delete\b/ },
  { what: DELETE, programs: 'gcloud az gsutil', args: /\b(?:delete|rm|rb)\b/ },
  { what: DEPLOY, programs: 'aws gcloud az', args: /\bdeploy\b/ },
  // Messages and payments
  { what: SEND, programs: 'mail mailx sendmail mutt swaks send-mailmessage' },
  {
    what: SEND,
    programs: 'curl wget invoke-restmethod invoke-webrequest irm iwr',
    args: /hooks\.slack\.com|slack\.com\/api\/chat|discord(?:app)?\.com\/api|api\.telegram\.org|api\.(?:sendgrid|resend|mailgun|twilio)\./,
    allowBroad: true,
  },
  { what: PAY, programs: 'curl', args: /api(?:-m)?\.(?:stripe|paypal)\.com/, allowBroad: true },
  { what: PAY, programs: 'stripe', args: /\b(?:create|update|capture|confirm|cancel|post)\b/ },
  // Access
  { what: ACCESS, programs: 'chmod', args: /^(?!(?:[ugoa]*\+x|0?[67][045][045])\b)/ },
  {
    what: ACCESS,
    programs:
      'chown chgrp icacls takeown setfacl set-acl useradd usermod userdel adduser passwd chpasswd visudo ssh-copy-id set-executionpolicy',
  },
  { what: ACCESS, programs: 'net', args: /\b(?:user|localgroup)\b/ },
  // Databases
  { what: DATABASE, programs: 'dropdb' },
  {
    what: DATABASE,
    programs: 'psql mysql mariadb sqlite3 sqlcmd mongosh mongo clickhouse-client',
    args: /\bdrop\b|\btruncate\b|\bdelete from\b|dropDatabase|(?:-c|-e|-Q|--eval|--command)[ =]\*/i,
  },
  { what: DATABASE, programs: 'redis-cli', args: /\b(?:flushall|flushdb|del)\b/i },
  { what: DATABASE, programs: 'prisma', args: /\b(?:migrate reset|db push|db execute)\b/ },
  { what: DATABASE, programs: 'supabase', args: /\bdb (?:reset|push|\*)/ },
  { what: DATABASE, programs: 'rails rake', args: /\bdb:(?:drop|reset|\*)/, allowBroad: true },
  { what: SEND_FILES, programs: 'scp rsync sftp ftp nc ncat', args: /^(?:-\S+ )*\*/ },
  // Credentials
  {
    what: CREDENTIALS,
    programs: 'printenv',
    args: /^$|\*|key|token|secret|pass|cred/i,
  },
  { what: CREDENTIALS, programs: 'op vault bw pass lpass' },
  { what: CREDENTIALS, programs: 'security', args: /\b(?:find|dump)-/ },
  { what: CREDENTIALS, programs: 'gpg', args: /--export-secret/, allowBroad: true },
];

/** Followed by a wildcard, these accept any code. */
const RUNS_ANYTHING = new Set(
  'python python2 python3 py node nodejs tsx ts-node deno bun ruby perl php lua osascript wscript cscript sudo doas env xargs eval exec npx bunx pnpx uvx claude ssh wsl invoke-expression iex start-process su nohup command time timeout nice'.split(
    ' ',
  ),
);
const RUNS_ANYTHING_TWO_WORDS =
  /^(?:(?:npm|pnpm|yarn) (?:exec|dlx)|uv run|poetry run|bundle exec|(?:docker|podman|kubectl) exec|(?:docker|podman) (?:run|compose)|docker-compose|go run) (?:-\S+ )*\*|^find .*-(?:exec|ok)\w* \*/;
/** `docker *` includes `docker run`, and `npm *` includes `npm exec`. */
const INCLUDES_RUNNER = new Set('npm pnpm yarn docker podman uv poetry go bundle'.split(' '));

function runsAnything({ program, args }: Command): boolean {
  if (program.startsWith('*')) return true;
  // `command -v` only looks up where a program is.
  if (program === 'command' && /^-[vV]$/.test(args[0] ?? '')) return false;
  if (INCLUDES_RUNNER.has(program) && /^\*+$/.test(args.join(' '))) return true;
  const name = program.replace(/\*+$/, '');
  if (!RUNS_ANYTHING.has(name) && !isShell(name)) {
    return RUNS_ANYTHING_TWO_WORDS.test([program, ...args].join(' ').slice(0, 1000));
  }
  if (name !== program) return true;
  // Only flags may stand before the wildcard: `python -c *`, not `python build.py *`.
  const firstWord = args.find((arg) => !/^[-/]\w/.test(arg));
  return firstWord?.startsWith('*') ?? false;
}

const DOWNLOADERS = new Set('curl wget invoke-restmethod invoke-webrequest irm iwr'.split(' '));

/** `curl *` or `curl -X POST *`, but not `curl https://example.com/*`. */
function reachesAnySite({ program, args }: Command): boolean {
  const name = program.replace(/\*+$/, '');
  if (!DOWNLOADERS.has(name)) return false;
  if (name !== program) return true;
  return args.some((arg) => /^\*+$/.test(arg)) && !args.some((arg) => /[.:/]/.test(arg));
}

const RISKS_BY_PROGRAM = new Map<string, CommandRisk[]>();
for (const risk of COMMAND_RISKS) {
  for (const program of risk.programs.split(' ')) {
    RISKS_BY_PROGRAM.set(program, [...(RISKS_BY_PROGRAM.get(program) ?? []), risk]);
  }
}

function commandRisk(spec: string): string | undefined {
  for (const command of parseCommands(spec)) {
    if (runsAnything(command)) return ANY_CODE;
    const program = command.program.replace(/\*+$/, '');
    const args = command.args.join(' ').slice(0, 1000);
    // `git -C *` leaves the rest of the command open too.
    const open = /^\*+$/.test(args.replace(/^(?:-\S+ )+(?=\*)/, ''));
    const onlyWildcard = open || args.startsWith('*') || program !== command.program;
    for (const risk of RISKS_BY_PROGRAM.get(program) ?? []) {
      if (!risk.args || risk.args.test(args) || (onlyWildcard && !risk.allowBroad))
        return risk.what;
    }
    if (reachesAnySite(command)) return SEND_DATA;
  }
  return sensitiveInCommand(spec).length > 0 ? CREDENTIALS : undefined;
}

/** Words in the name of an MCP tool. First match wins. */
const MCP_RISKS: { what: string; words: string }[] = [
  {
    what: PAY,
    words:
      'pay payment payments payout charge refund transfer purchase buy checkout invoice subscription',
  },
  { what: DATABASE, words: 'drop truncate sql' },
  { what: DELETE, words: 'delete remove destroy purge erase wipe trash terminate' },
  { what: DEPLOY, words: 'deploy deployment redeploy rollback' },
  { what: PUBLISH, words: 'publish release tweet' },
  { what: SEND, words: 'send reply forward comment notify broadcast post email sms' },
  {
    what: ACCESS,
    words:
      'grant revoke permission permissions share sharing invite role roles collaborator member',
  },
  { what: MERGE, words: 'merge' },
  { what: ANY_CODE, words: 'exec execute shell terminal eval' },
  { what: BROWSER, words: 'evaluate javascript' },
];
const MCP_SECRET_WORDS = /^(?:secrets?|passwords?|credentials?|tokens?|apikey)$/;
/** Tokens that are a unit of text or a design value, not a password. */
const HARMLESS_TOKENS = /^(?:count|design|usage|max|limit|color|theme)$/;
const READ_VERBS =
  /^(?:get|list|search|read|find|fetch|query|describe|view|show|count|check|lookup|download|draft)$/;
/** Used when a rule covers every tool of a server. */
const MCP_SERVERS: { what: string; name: RegExp }[] = [
  { what: PAY, name: /stripe|paypal|billing|payment/i },
  { what: SEND, name: /mail|slack|discord|telegram|whatsapp|twilio|teams/i },
  { what: DATABASE, name: /postgres|mysql|mongo|sqlite|supabase|database|^db$/i },
  { what: ANY_CODE, name: /shell|terminal|desktop.?commander|^ssh/i },
  { what: BROWSER, name: /playwright|puppeteer|chrome|browser/i },
  { what: DELETE, name: /github|gitlab/i },
  { what: 'change files in the folders it can reach', name: /filesystem/i },
  { what: DEPLOY, name: /vercel|netlify|cloudflare|kubernetes|k8s|^aws|terraform/i },
];

function mcpRisk(tool: string): string | undefined {
  const [, server = '', ...rest] = tool.split('__');
  const name = rest.join('__');
  if (name === '' || name === '*') return MCP_SERVERS.find((s) => s.name.test(server))?.what;
  const words = name
    .slice(0, 200)
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  const secret = words.filter((word) => MCP_SECRET_WORDS.test(word));
  const harmless = words.some((word) => HARMLESS_TOKENS.test(word));
  if (secret.some((word) => !harmless || !word.startsWith('token'))) return CREDENTIALS;
  const joined = words.join('_');
  if (/(?:start_process|run_(?:command|script))/.test(joined)) return ANY_CODE;
  if (joined.includes('run_code')) return BROWSER;
  if (READ_VERBS.test(words[0] ?? '') || words.includes('draft')) return undefined;
  return MCP_RISKS.find((risk) => {
    const list = risk.words.split(' ');
    return words.some((word) => list.includes(word));
  })?.what;
}

const isFileTool = (tool: string) => /^(?:Read|Edit|Write|MultiEdit|NotebookEdit)$/.test(tool);

/** No path at all, or the whole disk or home folder. `//` starts at the root, `/` at the project. */
function coversAllFiles(spec: string | undefined): boolean {
  if (spec === undefined || spec === '') return true;
  const path = spec.replaceAll('\\', '/').toLowerCase();
  if (!/^(?:~|\/\/|[a-z]:)/.test(path) || !path.endsWith('*')) return false;
  const folder = path.replace(/[/*]+$/, '');
  return /^(?:~|(?:\/\/)?(?:\/?[a-z]:?)?(?:\/{0,2}(?:users|home|root)(?:\/[^/]+)?)?)$/.test(folder);
}

/** Files that decide what Claude or your shell may do next time. */
const SETUP_FILES =
  /(?:^|\/)(?:\.claude\/(?:\*|settings|hooks)|\.(?:bash|zsh)(?:rc|env|_profile)|\.profile|\.gitconfig|\.ssh\/)/i;

export function findRisk(rule: Rule): Risk | undefined {
  const { tool, spec } = parseRule(rule.raw);
  if (tool.startsWith('mcp__')) {
    const what = mcpRisk(tool);
    return what ? { what, broad: true, better: 'remove', anyCode: what === ANY_CODE } : undefined;
  }
  if (isFileTool(tool) && coversAllFiles(spec)) {
    return tool === 'Read'
      ? { what: READ_FILES, broad: true, better: 'remove', files: 'read' }
      : { what: CHANGE_FILES, broad: true, better: 'remove', files: 'edit' };
  }
  if (tool === 'WebFetch' && /^(?:domain[: ])?\**$/.test(spec ?? '')) {
    return { what: SEND_DATA, broad: true, better: 'remove' };
  }
  if (spec === undefined) return undefined;
  if (isFileTool(tool) && tool !== 'Read' && SETUP_FILES.test(spec.replaceAll('\\', '/'))) {
    return { what: CHANGE_SETUP, broad: true, better: 'remove' };
  }
  const broad = spec.includes('*');
  if (isShellTool(tool)) {
    const what = commandRisk(spec);
    // Claude runs cat and similar commands without a rule, so only an ask rule stops them.
    const better = what === CREDENTIALS && sensitiveInCommand(spec).length > 0 ? 'ask' : 'remove';
    return what ? { what, broad, better, anyCode: what === ANY_CODE } : undefined;
  }
  if (tool === 'Read') {
    const path = spec.replace(/\/\*+$/, '');
    if (!sensitiveKind(path) && !sensitiveKind(spec)) return undefined;
    // Files in the project can be read without a rule. Others make Claude ask by default.
    const outside = /^(?:~|\/\/|[A-Za-z]:)/.test(spec);
    return { what: CREDENTIALS, broad, better: outside ? 'remove' : 'ask' };
  }
  return undefined;
}

/** Matches `*` in the pattern against any text. */
function globMatches(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    if (pattern[p] === '*') {
      star = p++;
      mark = t;
    } else if (pattern[p] === text[t]) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

/** The project folder for project rules, nothing for rules that apply everywhere. */
function folderOf(rule: Rule): string | undefined {
  if (rule.scope === 'user' || rule.scope === 'managed') return undefined;
  return rule.file.replaceAll('\\', '/').replace(/\/[^/]*$/, '');
}

/** True if both rules can apply in the same project. */
function shareProject(a: Rule, b: Rule): boolean {
  const first = folderOf(a);
  const second = folderOf(b);
  return first === undefined || second === undefined || first === second;
}

interface FilePattern {
  anchor: 'root' | 'home' | 'project' | 'cwd';
  segments: string[];
}

function filePattern(spec: string): FilePattern {
  let path = spec.replaceAll('\\', '/').replace(/^(?:\/\/)?([A-Za-z]):(?=\/|$)/, '//$1');
  // Windows ignores case.
  if (/^\/\/[A-Za-z](?:\/|$)/.test(path)) path = path.toLowerCase();
  const anchor = path.startsWith('//')
    ? 'root'
    : /^~(?:\/|$)/.test(path)
      ? 'home'
      : path.startsWith('/')
        ? 'project'
        : 'cwd';
  const segments = path.split('/').filter((part) => part !== '' && part !== '.');
  return { anchor, segments: anchor === 'home' ? segments.slice(1) : segments };
}

/** Compares folders by whole names. Anything unusual counts as not contained. */
function containsFiles(wide: Rule, narrow: Rule, wideSpec: string, narrowSpec: string): boolean {
  const w = filePattern(wideSpec);
  const n = filePattern(narrowSpec);
  // A single slash starts at a folder that depends on the settings file.
  if (w.anchor === 'project' && n.anchor === 'project' && wide.file !== narrow.file) return false;
  if (wideSpec === narrowSpec) return true;
  if (/^!/.test(wideSpec) || /^!/.test(narrowSpec) || n.segments.includes('..')) return false;
  if (w.segments.at(-1) !== '**') return false;
  const folder = w.segments.slice(0, -1);
  if (w.anchor === 'root' && folder.length === 0) return true;
  if (w.anchor !== n.anchor || n.segments.length <= folder.length) return false;
  return folder.every((name, i) => name === n.segments[i] && !/[*?[\]{}\\!]|^\.\.$/.test(name));
}

/** True if everything the narrow rule matches is also matched by the wide one. */
function contains(wide: Rule, narrow: Rule): boolean {
  const w = parseRule(wide.raw);
  const n = parseRule(narrow.raw);
  const wholeTool = w.spec === undefined || /^\*+$/.test(w.spec);
  if (n.tool.startsWith('mcp__')) {
    // With a parameter, the rule matches only some calls of the tool.
    if (!wholeTool && w.spec !== n.spec) return false;
    return w.tool === n.tool || n.tool.startsWith(`${w.tool}__`) || globMatches(w.tool, n.tool);
  }
  if (w.tool !== n.tool) return false;
  if (w.spec === undefined) return true;
  if (isFileTool(w.tool)) {
    return n.spec !== undefined && containsFiles(wide, narrow, w.spec, n.spec);
  }
  if (wholeTool && isShellTool(w.tool)) return true;
  if (n.spec === undefined) return false;
  // A star in the narrow rule counts as plain text here, so only a wider pattern can match it.
  return globMatches(w.spec, n.spec) || (w.spec.endsWith(' *') && w.spec.slice(0, -2) === n.spec);
}

/** True if a deny or ask rule already stops everything the allow rule would let through. */
export function isCovered(allow: Rule, guard: Rule): boolean {
  if (guard.decision === 'allow') return false;
  const folder = folderOf(guard);
  if (folder !== undefined && folder !== folderOf(allow)) return false;
  return contains(guard, allow);
}

/** True if the wide allow rule lets through everything the other one does, and more. */
export function isWider(wide: Rule, narrow: Rule): boolean {
  return (
    wide.decision === 'allow' &&
    narrow.decision === 'allow' &&
    shareProject(wide, narrow) &&
    contains(wide, narrow) &&
    !contains(narrow, wide)
  );
}
