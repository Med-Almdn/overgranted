export type Decision = 'allow' | 'ask' | 'deny';
export type Scope = 'user' | 'project' | 'local' | 'managed';
export type Severity = 'high' | 'medium' | 'low';
/** `?` when a settings file could not be read or there was nothing to check, so a grade would be a guess. */
export type Grade = 'A' | 'B' | 'C' | 'D' | 'F' | '?';
export type Format = 'terminal' | 'json';

/** One permission rule. `raw` is the exact string in `file` and may contain a secret. */
export interface Rule {
  id: string;
  raw: string;
  decision: Decision;
  scope: Scope;
  /** Absolute path of the settings file that holds the rule. */
  file: string;
}

/** One past tool call. `input` is untrusted and may contain secrets. */
export interface ToolCall {
  tool: string;
  input: Record<string, unknown>;
  /** ISO timestamp. */
  at: string;
  /** Working directory recorded for the call. */
  project: string;
  /** First working directory of the session. Project rules follow this one. */
  sessionStart?: string;
  /** The call was refused or found nothing, so no file was opened. */
  refused?: boolean;
}

/** Name only. Never carry keys, env values, headers or URLs. */
export interface McpServer {
  name: string;
  scope: Scope;
  file: string;
}

export interface CollectOptions {
  /** Home folder to inspect. Tests always pass a temporary one. */
  home: string;
  /** Current project folder. */
  cwd: string;
  /** Include every project found in the history. */
  all?: boolean;
  /** Overrides the platform's managed settings path. */
  managedFile?: string;
}

export interface Collected {
  rules: Rule[];
  calls: ToolCall[];
  servers: McpServer[];
  /** permissions.defaultMode that takes effect, for example bypassPermissions. */
  defaultMode?: string;
  history: {
    from?: string;
    to?: string;
    files: number;
    skippedLines: number;
    /** Some history could not be read, so nothing may be called unused. */
    incomplete?: boolean;
  };
  /** A settings file could not be read, so rules may be missing. */
  settingsIncomplete?: boolean;
  /** Dates of the last message in each session that ran with permission checks off. */
  bypassSessions?: string[];
  warnings: string[];
}

export interface RuleUsage {
  rule: Rule;
  count: number;
  lastUsed?: string;
  /** `unsure` rules must never be described as unused. */
  confidence: 'exact' | 'unsure';
  /** Oldest call where this rule could have applied. */
  since?: string;
}

export interface Matched {
  /** One entry for every rule, in the same order as Collected.rules. */
  usage: RuleUsage[];
  /** Calls per configured MCP server name, including zeros. */
  serverUse: Record<string, number>;
}

/** Past reads of one kind of file from one project. */
export interface ReadPlace {
  /** Folder name only, or the last two names if several projects share it. */
  project: string;
  count: number;
  /** ISO timestamps of the first and last read, when known. */
  from?: string;
  to?: string;
}

/** All text here is already redacted. */
export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  reason: string;
  /** Points lost, after caps. */
  points: number;
  ruleIds: string[];
  /** Where sensitive files were read, most recent first. */
  places?: ReadPlace[];
  /** Deny rules that would block this from now on. Only those that are still missing. */
  denyRules?: string[];
  suggestion?: 'remove' | 'ask';
}

export interface Assessment {
  score: number;
  grade: Grade;
  /** No rules, servers or past calls were found, which is why the grade is `?`. */
  noData?: boolean;
  findings: Finding[];
}

export interface FixChange {
  file: string;
  /** Exact stored string. Show it only through redact(). */
  raw: string;
  action: 'remove' | 'ask' | 'deny';
  /** With 'deny': the rules to add. `raw` is then only their text for display. */
  add?: string[];
  reason: string;
}

export interface FixPlan {
  changes: FixChange[];
  /** A settings file that does not exist yet and is created if one of its changes is chosen. */
  create?: string;
  /** SHA-256 of each file when the plan was made. */
  hashes: Record<string, string>;
  /** Suggestions that cannot be applied, such as managed rules. */
  skipped: { raw: string; reason: string }[];
}

export interface FixOptions {
  /** Folder for backups, for example ~/.overgranted/backups. */
  backupDir: string;
}

export interface UndoResult {
  restored: string[];
  /** Files edited since the fix. Not restored unless force is set. */
  changedSince: string[];
}
