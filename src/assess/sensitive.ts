import type { ReadPlace, ToolCall } from '../types.js';
import { parseCommands } from './command.js';

export interface SensitiveKind {
  id: string;
  /** Used in "Claude read ... 3 times". */
  label: string;
}

/** Examples, public keys and source code such as next.env.js. */
const HARMLESS =
  /\.(?:example|sample|template|tmpl|dist|defaults?|schema|pub|md|[cm]?[jt]sx?|py|rb|go|rs|java|kt|php|cs|vue|svelte|html|css|map|snap)$/;

/** Tested in order against a lower-case path with forward slashes. */
const KINDS: (SensitiveKind & { path: RegExp; except?: RegExp })[] = [
  { id: 'env', label: 'an environment file (.env)', path: /(?:^|\/)[^/]*\.env(?:rc|[.*][^/]*)?$/ },
  {
    id: 'private-key',
    label: 'a private key',
    path: /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)[^/]*|[^/]+\.(?:pem|key|p12|pfx|ppk|jks|keystore))$/,
    except: /(?:cert|chain|public|(?:^|\/)ca[^/]*\.pem$)/,
  },
  {
    id: 'credential-store',
    label: 'a credential store',
    path: /(?:^|\/)(?:\.?credentials(?:\.(?:json|ya?ml|toml|db))?|secrets?\.(?:json|ya?ml|toml)|[^/]+\.(?:kdbx|keychain|keychain-db)|login data|logins\.json|key4\.db|shadow|\.vault-token)$/,
    except: /\/\.aws\/|\/gcloud\//,
  },
  {
    id: 'cloud',
    label: 'a cloud credentials file',
    path: /(?:^|\/)(?:\.aws(?:\/(?:credentials|\*+|sso\/.*|cli\/.*))?|gcloud\/(?:credentials|application_default_credentials|access_tokens|legacy_credentials)[^/]*(?:\/.*)?|\.azure\/[^/]*token[^/]*|\.kube\/config|[^/]*service[-_]account[^/]*\.json)$/,
  },
  {
    id: 'login',
    label: 'a file with login tokens',
    path: /(?:^|\/)(?:\.npmrc|\.pypirc|[._]netrc|\.git-credentials|\.pgpass|\.my\.cnf|\.docker\/config\.json|gh\/hosts\.ya?ml)$/,
  },
  {
    id: 'ssh',
    label: 'an SSH file',
    path: /(?:^|\/)\.ssh(?:\/.*)?$/,
    except: /\/(?:known_hosts[^/]*|authorized_keys)$/,
  },
];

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

/** Kinds of sensitive files that a command line would print. */
export function sensitiveInCommand(text: string): SensitiveKind[] {
  const found = new Set<SensitiveKind>();
  for (const { program, args, inputs } of parseCommands(text)) {
    const files = [...inputs];
    if (READERS.has(program)) {
      const plain = args.filter((arg) => !arg.startsWith('-'));
      files.push(...(PATTERN_FIRST.has(program) ? plain.slice(1) : plain));
    }
    for (const file of files) {
      const kind = sensitiveKind(file);
      if (kind) found.add(kind);
    }
  }
  return [...found];
}

export interface SensitiveReads {
  count: number;
  /** Most recent first. */
  places: ReadPlace[];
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
  for (const { tool, input, at, project, sessionStart } of calls) {
    let kinds: SensitiveKind[] = [];
    if (tool === 'Read' && typeof input.file_path === 'string') {
      const kind = sensitiveKind(input.file_path);
      if (kind) kinds = [kind];
    } else if ((tool === 'Bash' || tool === 'PowerShell') && typeof input.command === 'string') {
      kinds = sensitiveInCommand(input.command);
    }
    if (kinds.length === 0) continue;
    // Windows records the same drive as both C: and c:.
    const path = parts(sessionStart ?? project)
      .join('/')
      .replace(/^[a-z]:/, (drive) => drive.toUpperCase());
    const time = Date.parse(at);
    const date = Number.isNaN(time) ? undefined : new Date(time).toISOString();
    for (const kind of kinds) {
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
      },
    ]),
  );
}
