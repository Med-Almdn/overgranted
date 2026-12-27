import type { ReadPlace, ToolCall } from '../types.js';
import { parseCommands } from './command.js';
import { containsSecret } from './redact.js';

export interface SensitiveKind {
  id: string;
  /** Used in "Claude read ... 3 times". */
  label: string;
  /** Used when the file name itself cannot be turned into a rule. */
  deny: string[];
  /** Folders to block as a whole, because the names inside say little. */
  folder?: RegExp;
}

/** Examples, public keys and source code such as next.env.js. */
const HARMLESS =
  /\.(?:example|sample|template|tmpl|dist|defaults?|schema|pub|md|[cm]?[jt]sx?|py|rb|go|rs|java|kt|php|cs|vue|svelte|html|css|map|snap)$/;

/** Tested in order against a lower-case path with forward slashes. */
const KINDS: (SensitiveKind & { path: RegExp; except?: RegExp })[] = [
  {
    id: 'env',
    label: 'an environment file (.env)',
    deny: [
      'Read(//**/.env)',
      'Read(//**/.env.local)',
      'Read(//**/.env.*.local)',
      'Read(//**/.env.production)',
    ],
    path: /(?:^|\/)[^/]*\.env(?:rc|[.*][^/]*)?$/,
  },
  {
    id: 'private-key',
    label: 'a private key',
    deny: ['Read(//**/*.pem)', 'Read(//**/*.key)', 'Read(//**/id_rsa)', 'Read(//**/id_ed25519)'],
    path: /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|[^/]+\.(?:pem|key|p12|pfx|ppk|jks|keystore))$/,
    except: /(?:cert|chain|public|(?:^|\/)ca[^/]*\.pem$)/,
  },
  {
    id: 'credential-store',
    label: 'a credential store',
    deny: [
      'Read(//**/credentials.json)',
      'Read(//**/.credentials.json)',
      'Read(//**/secrets.json)',
      'Read(//**/secrets.yml)',
      'Read(//**/secrets.yaml)',
    ],
    path: /(?:^|\/)(?:\.?credentials(?:\.(?:json|ya?ml|toml|db))?|secrets?\.(?:json|ya?ml|toml)|[^/]+\.(?:kdbx|keychain|keychain-db)|login data|logins\.json|key4\.db|shadow|\.vault-token)$/,
    except: /\/\.aws\/|\/gcloud\//,
  },
  {
    id: 'cloud',
    label: 'a cloud credentials file',
    deny: [
      'Read(//**/.aws/**)',
      'Read(//**/gcloud/**)',
      'Read(//**/.azure/**)',
      'Read(//**/.kube/config)',
    ],
    folder: /(?:^|\/)(\.aws|gcloud|\.azure)(?:\/|$)/i,
    path: /(?:^|\/)(?:\.aws(?:\/(?:credentials|\*+|sso\/.*|cli\/.*))?|gcloud\/(?:credentials|application_default_credentials|access_tokens|legacy_credentials)[^/]*(?:\/.*)?|\.azure\/[^/]*token[^/]*|\.kube\/config|[^/]*service[-_]account[^/]*\.json)$/,
  },
  {
    id: 'login',
    label: 'a file with login tokens',
    deny: [
      'Read(//**/.npmrc)',
      'Read(//**/.pypirc)',
      'Read(//**/.netrc)',
      'Read(//**/.git-credentials)',
    ],
    path: /(?:^|\/)(?:\.npmrc|\.pypirc|[._]netrc|\.git-credentials|\.pgpass|\.my\.cnf|\.docker\/config\.json|gh\/hosts\.ya?ml)$/,
  },
  {
    id: 'ssh',
    label: 'an SSH file',
    deny: ['Read(//**/.ssh/**)'],
    folder: /(?:^|\/)(\.ssh)(?:\/|$)/i,
    path: /(?:^|\/)\.ssh(?:\/.*)?$/,
    except: /\/(?:known_hosts[^/]*|authorized_keys)$/,
  },
];

/** Names too common to block everywhere without their folder. */
const NEEDS_FOLDER = /^(?:config|config\.json|hosts\.ya?ml|credentials)$/i;

/**
 * Deny rules for the file that was read. They start with // because a rule
 * without it only covers the folder that Claude was started in.
 */
function rulesFor(kind: SensitiveKind, path: string): string[] {
  const clean = path.trim().replaceAll('\\', '/');
  const folder = kind.folder?.exec(clean)?.[1];
  if (folder) return [`Read(//**/${folder}/**)`];
  const parts = clean.split('/').filter(Boolean);
  const name = parts.at(-1) ?? '';
  const tail = NEEDS_FOLDER.test(name) ? parts.slice(-2).join('/') : name;
  // The text comes from history, so only plain names go into a rule.
  if (!/^[\w.@+-]+(?:\/[\w.@+-]+)?$/.test(tail) || tail.length > 80 || containsSecret(tail)) {
    return kind.deny;
  }
  return [`Read(//**/${tail})`];
}

/** True if a deny rule in user or managed settings already covers a rule from rulesFor. */
export function isDenied(wanted: string, denied: string[]): boolean {
  const target = wanted.slice('Read(//**/'.length, -1).toLowerCase();
  return denied.some((raw) => {
    const rule = raw.trim();
    if (rule === 'Read' || rule === 'Read(//**)' || rule === wanted) return true;
    const spec = /^Read\((?:\/\/\*\*|~)\/(.+)\)$/.exec(rule)?.[1]?.toLowerCase();
    if (!spec) return false;
    if (spec === '**' || spec === '*') return rule.startsWith('Read(//');
    if (spec === target) return true;
    if (rule.startsWith('Read(~') || spec.includes('/') || target.includes('/')) return false;
    const pattern = spec.split(/\*+/).map((part) => part.replace(/[^\w]/g, '\\$&'));
    return pattern.length < 6 && new RegExp(`^${pattern.join('.*')}$`).test(target);
  });
}

export function sensitiveKind(path: string): SensitiveKind | undefined {
  const clean = path.trim().replaceAll('\\', '/').toLowerCase();
  if (clean.length > 4096 || HARMLESS.test(clean)) return undefined;
  return KINDS.find((kind) => kind.path.test(clean) && !kind.except?.test(clean));
}

const READERS = new Set(
  'cat less more head tail bat batcat tac nl strings xxd od hexdump base64 cut sort uniq type get-content gc grep egrep fgrep rg sed awk jq yq select-string sls findstr'.split(
    ' ',
  ),
);
/** Their first argument is a search pattern or script, not a file. */
const PATTERN_FIRST = new Set(
  'grep egrep fgrep rg sed awk jq yq select-string sls findstr'.split(' '),
);

/** Sensitive files that a command line would print. */
function filesInCommand(text: string): [SensitiveKind, string][] {
  const found: [SensitiveKind, string][] = [];
  for (const { program, args, inputs } of parseCommands(text)) {
    const files = [...inputs];
    if (READERS.has(program)) {
      const plain = args.filter((arg) => !arg.startsWith('-'));
      files.push(...(PATTERN_FIRST.has(program) ? plain.slice(1) : plain));
    }
    for (const file of files) {
      const kind = sensitiveKind(file);
      if (kind) found.push([kind, file]);
    }
  }
  return found;
}

export function sensitiveInCommand(text: string): SensitiveKind[] {
  return [...new Set(filesInCommand(text).map(([kind]) => kind))];
}

export interface SensitiveReads {
  count: number;
  /** Most recent first. */
  places: ReadPlace[];
  /** Deny rules for the files that were read. */
  deny: string[];
}

const parts = (path: string) => path.split(/[\\/]+/).filter(Boolean);

/** Gives each project its folder name, or two names when that would be ambiguous. */
function namePlaces(places: Map<string, ReadPlace>): ReadPlace[] {
  const names = [...places.keys()].map((path) => parts(path).at(-1));
  return [...places]
    .map(([path, place]) => {
      const last = parts(path).at(-1);
      const shared = names.filter((name) => name === last).length > 1;
      const project = parts(path)
        .slice(shared ? -2 : -1)
        .join('/');
      return { ...place, project: project || 'unknown project' };
    })
    .sort((a, b) => (b.to ?? '').localeCompare(a.to ?? '') || b.count - a.count);
}

/** Past reads per kind, with their projects and dates. One call counts once per kind. */
export function findSensitiveReads(calls: ToolCall[]): Map<SensitiveKind, SensitiveReads> {
  const found = new Map<SensitiveKind, Map<string, ReadPlace>>();
  const rules = new Map<SensitiveKind, Set<string>>();
  for (const { tool, input, at, project, sessionStart, refused } of calls) {
    if (refused) continue;
    let files: [SensitiveKind, string][] = [];
    if (tool === 'Read' && typeof input.file_path === 'string') {
      const kind = sensitiveKind(input.file_path);
      if (kind) files = [[kind, input.file_path]];
    } else if ((tool === 'Bash' || tool === 'PowerShell') && typeof input.command === 'string') {
      files = filesInCommand(input.command);
    }
    if (files.length === 0) continue;
    for (const [kind, file] of files) {
      const known = rules.get(kind) ?? new Set();
      rules.set(kind, known);
      for (const rule of rulesFor(kind, file)) known.add(rule);
    }
    // Windows records the same drive as both C: and c:.
    const path = parts(sessionStart ?? project)
      .join('/')
      .replace(/^[a-z]:/, (drive) => drive.toUpperCase());
    const time = Date.parse(at);
    const date = Number.isNaN(time) ? undefined : new Date(time).toISOString();
    for (const kind of new Set(files.map(([kind]) => kind))) {
      const places = found.get(kind) ?? new Map<string, ReadPlace>();
      found.set(kind, places);
      const place = places.get(path) ?? { project: '', count: 0 };
      places.set(path, place);
      place.count++;
      if (date && (!place.from || date < place.from)) place.from = date;
      if (date && (!place.to || date > place.to)) place.to = date;
    }
  }
  return new Map(
    [...found].map(([kind, places]) => [
      kind,
      {
        count: [...places.values()].reduce((sum, place) => sum + place.count, 0),
        places: namePlaces(places),
        deny: [...(rules.get(kind) ?? [])].sort(),
      },
    ]),
  );
}
