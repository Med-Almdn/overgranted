import { constants } from 'node:fs';
import { access, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isCovered } from '../assess/risks.js';
import type {
  Assessment,
  Collected,
  FixChange,
  FixOptions,
  FixPlan,
  Rule,
  UndoResult,
} from '../types.js';
import {
  type BackupEntry,
  checkBackup,
  createBackup,
  markUndone,
  openBackups,
  readBackup,
} from './backup.js';
import { type Action, addDenyRules, allowRules, EditError, editSettings } from './edit.js';
import {
  ChangedError,
  DamagedError,
  errorCode,
  isNetworkPath,
  isSettingsPath,
  readSettings,
  reasonOf,
  replaceFile,
  sha256,
  show,
} from './files.js';

/** Extra text for the preview only. */
interface NotedChange extends FixChange {
  note?: string;
  /** The file belongs to a project and is shared through it. */
  shared?: boolean;
}

const realOrSame = (file: string) => realpath(file).catch(() => file);

/** Reads the settings files but writes nothing. */
export async function planFix(
  collected: Collected,
  assessment: Assessment,
  userFile?: string,
): Promise<FixPlan> {
  const plan: FixPlan = { changes: [], hashes: {}, skipped: [] };
  const skip = (raw: string, reason: string) => plan.skipped.push({ raw, reason });

  const chosen = new Map<string, { action: Action; reason: string }>();
  const known = new Set(collected.rules.map((rule) => rule.id));
  for (const { suggestion, ruleIds, title, reason } of assessment.findings) {
    if (!suggestion) continue;
    const usable = ruleIds.filter((id) => known.has(id));
    if (!usable.length) skip(title, 'It is not tied to a rule that can be changed.');
    for (const id of usable) {
      const earlier = chosen.get(id);
      if (!earlier || (earlier.action === 'ask' && suggestion === 'remove')) {
        chosen.set(id, { action: suggestion, reason });
      }
    }
  }

  const managed = new Set<string>();
  for (const rule of collected.rules) {
    if (rule.scope === 'managed') managed.add(await realOrSame(rule.file));
  }

  // Group by real file, so two paths to one file count once.
  const files = new Map<string, { file: string; changes: Map<string, NotedChange> }>();
  for (const rule of collected.rules) {
    const choice = chosen.get(rule.id);
    if (!choice) continue;
    if (isNetworkPath(rule.file)) {
      skip(rule.raw, ON_NETWORK);
      continue;
    }
    const real = await realOrSame(rule.file);
    const problem = isNetworkPath(real) ? ON_NETWORK : cannotChange(rule, managed.has(real));
    if (problem) {
      skip(rule.raw, problem);
      continue;
    }
    const group = files.get(real) ?? { file: rule.file, changes: new Map() };
    files.set(real, group);
    const earlier = group.changes.get(rule.raw);
    if (!earlier || (earlier.action === 'ask' && choice.action === 'remove')) {
      group.changes.set(rule.raw, { file: group.file, raw: rule.raw, ...choice });
    }
  }

  for (const [real, { file, changes }] of files) {
    try {
      const { bytes } = await readSettings(file);
      const present = allowRules(bytes);
      for (const raw of [...changes.keys()]) {
        if (present.has(raw)) continue;
        skip(raw, 'It is no longer in the allow list.');
        changes.delete(raw);
      }
      if (!changes.size) continue;
      if ((await stat(real)).nlink > 1) throw new EditError('it is hard linked to another file');
      await access(real, constants.W_OK);
      editSettings(bytes, actionsOf([...changes.values()]));
      plan.hashes[file] = sha256(bytes);
      plan.changes.push(...changes.values());
    } catch (error) {
      const why = error instanceof EditError ? error.message : reasonOf(error);
      for (const raw of changes.keys()) skip(raw, `${show(file)} cannot be edited safely: ${why}.`);
    }
  }
  await addNotes(plan.changes, collected);
  if (userFile) await planDenyRules(plan, assessment, userFile, managed);
  // The preview lists changes by file, so number them in that order.
  const order = [...new Set(plan.changes.map(({ file }) => file))];
  plan.changes.sort((a, b) => order.indexOf(a.file) - order.indexOf(b.file));
  return plan;
}

const EMPTY_SETTINGS = '{}\n';

/** Offers to block the kinds of sensitive files that Claude has read, for every project. */
async function planDenyRules(
  plan: FixPlan,
  assessment: Assessment,
  userFile: string,
  managed: Set<string>,
): Promise<void> {
  const changes = assessment.findings.flatMap(({ title, denyRules }): FixChange[] =>
    denyRules?.length
      ? [
          {
            file: userFile,
            raw: denyRules.join(', '),
            action: 'deny',
            add: denyRules,
            reason: `${title}. Claude will no longer open or edit these files in any project. Scripts that Claude runs may still read them.`,
          },
        ]
      : [],
  );
  if (!changes.length) return;
  try {
    if (isNetworkPath(userFile)) throw new EditError('it is on a network drive');
    const found = await readSettings(userFile).catch(async (error) => {
      if (errorCode(error) !== 'ENOENT') throw error;
      // Only when the .claude folder is there, and not for a link that leads nowhere.
      const folder = await realpath(dirname(userFile));
      if (isNetworkPath(folder)) throw new EditError('it is on a network drive');
      return undefined;
    });
    if (!found) {
      plan.create = userFile;
      plan.hashes[userFile] = sha256(Buffer.from(EMPTY_SETTINGS));
      plan.changes.push(...changes);
      return;
    }
    const { real, bytes } = found;
    if (isNetworkPath(real)) throw new EditError('it is on a network drive');
    if (managed.has(real)) throw new EditError('your organization manages it');
    if ((await stat(real)).nlink > 1) throw new EditError('it is hard linked to another file');
    await access(real, constants.W_OK);
    addDenyRules(
      bytes,
      changes.flatMap(({ add }) => add ?? []),
    );
    // The same file may already be in the plan under another path.
    let file = userFile;
    for (const other of Object.keys(plan.hashes)) {
      if ((await realOrSame(other)) === real) file = other;
    }
    const hash = sha256(bytes);
    if ((plan.hashes[file] ?? hash) !== hash) throw new EditError('it changed just now');
    plan.hashes[file] = hash;
    plan.changes.push(...changes.map((change) => ({ ...change, file })));
  } catch (error) {
    const why =
      error instanceof EditError
        ? error.message
        : errorCode(error) === 'ENOENT'
          ? 'its folder does not exist'
          : reasonOf(error);
    for (const { raw } of changes) {
      plan.skipped.push({ raw, reason: `${show(userFile)} cannot be edited safely: ${why}.` });
    }
  }
}

const ON_NETWORK = 'It is on a network drive, which this tool does not change.';

async function addNotes(changes: NotedChange[], collected: Collected): Promise<void> {
  const reals = new Map<string, string>();
  for (const { file } of collected.rules) {
    if (!reals.has(file)) reals.set(file, isNetworkPath(file) ? file : await realOrSame(file));
  }
  const realOf = (file: string) => reals.get(file) ?? file;
  const keyOf = ({ file, raw }: { file: string; raw: string }) => `${realOf(file)}\n${raw}`;
  const planned = new Set(changes.map(keyOf));
  const staying = collected.rules.filter((r) => r.decision === 'allow' && !planned.has(keyOf(r)));

  for (const change of changes) {
    const sameFile = collected.rules.filter((r) => realOf(r.file) === realOf(change.file));
    // In the home folder one file is both the user's and the project's.
    if (sameFile.length > 0 && sameFile.every((r) => r.scope === 'project')) change.shared = true;

    if (change.action === 'remove') {
      continue;
    }
    const source = sameFile.find((r) => r.raw === change.raw);
    if (!source) continue;
    const everywhere = sameFile.some((r) => r.scope === 'user');
    const guard: Rule = { ...source, decision: 'ask', scope: 'user' };
    const covered = staying.filter(
      (r) =>
        (everywhere ||
          r.scope === 'user' ||
          r.scope === 'managed' ||
          dirname(r.file) === dirname(source.file)) &&
        isCovered(r, guard),
    );
    const names = [...new Set(covered.map((r) => `"${show(r.raw)}"`))];
    if (!names.length) continue;
    const more = names.length > 3 ? ` and ${names.length - 3} more` : '';
    change.note = `Claude will ask for these too: ${names.slice(0, 3).join(', ')}${more}.`;
  }
}

function cannotChange(rule: Rule, managed: boolean): string | undefined {
  if (rule.scope === 'managed' || managed) {
    return 'Your organization manages it, so this tool never edits it.';
  }
  if (rule.decision !== 'allow') return 'Only allow rules can be changed.';
  if (!isSettingsPath(rule.file)) return 'It is not in a Claude Code settings file.';
  return undefined;
}

function actionsOf(changes: FixChange[]): Map<string, Action> {
  const actions = new Map<string, Action>();
  for (const { raw, action } of changes) {
    if (action === 'deny') continue;
    if (action !== 'remove' && action !== 'ask') throw new Error('The plan has an unknown action.');
    if (actions.get(raw) !== 'remove') actions.set(raw, action);
  }
  return actions;
}

function editAll(bytes: Buffer, changes: FixChange[]): Buffer {
  const actions = actionsOf(changes);
  const added = changes.flatMap(({ action, add }) => (action === 'deny' ? (add ?? []) : []));
  const edited = actions.size ? editSettings(bytes, actions) : bytes;
  return added.length ? addDenyRules(edited, added) : edited;
}

/** Plain-text preview, safe to print. Change number 1 is `plan.changes[0]`. */
export function describePlan(plan: FixPlan): string {
  const lines: string[] = [];
  for (const file of new Set(plan.changes.map((change) => change.file))) {
    if (lines.length) lines.push('');
    lines.push(show(file));
    const changes: NotedChange[] = plan.changes.filter((change) => change.file === file);
    if (file === plan.create) {
      lines.push(
        '  This file will be created. If you undo the fix, it stays as an empty settings file.',
      );
    }
    if (changes.some((change) => change.shared)) {
      lines.push('  This file is shared with everyone who uses the project.');
    }
    for (const change of changes) {
      const { raw, action, reason, note } = change;
      const number = plan.changes.indexOf(change) + 1;
      const what =
        action === 'deny'
          ? `Block ${(change.add ?? []).map((rule) => `"${show(rule)}"`).join(', ')}`
          : action === 'remove'
            ? `Remove "${show(raw)}"`
            : `Ask before allowing "${show(raw)}"`;
      lines.push(`  ${number}. ${what}. ${show(reason)}${note ? ` ${show(note)}` : ''}`);
    }
  }
  if (!lines.length) {
    lines.push(plan.skipped.length ? 'No change can be made.' : 'There is nothing to change.');
  }
  if (plan.skipped.length) {
    lines.push('', 'Not changed');
    for (const { raw, reason } of plan.skipped) lines.push(`  - "${show(raw)}". ${show(reason)}`);
  }
  return lines.join('\n');
}

/** Returns the backup id. */
export async function applyFix(plan: FixPlan, options: FixOptions): Promise<string> {
  if (!plan.changes.length) throw new Error('There is nothing to change.');

  const { create } = plan;
  if (create && plan.changes.some(({ file }) => file === create)) {
    if (!isSettingsPath(create)) throw new Error('The plan is not valid. Nothing was changed.');
    // wx fails if the file appeared after the preview.
    await writeFile(create, EMPTY_SETTINGS, { flag: 'wx', mode: 0o600 }).catch((error) => {
      throw new Error(`Could not create ${show(create)}: ${reasonOf(error)}. Nothing was changed.`);
    });
  }

  // Check everything before the first write.
  const ready = [];
  const seen = new Set<string>();
  for (const file of new Set(plan.changes.map((change) => change.file))) {
    const stop = (why: string) => new Error(`${show(file)} ${why}. Nothing was changed.`);
    if (!isSettingsPath(file)) throw stop('is not a Claude Code settings file');
    const { real, bytes } = await readSettings(file).catch((error) => {
      throw stop(`could not be read: ${reasonOf(error)}`);
    });
    if (isNetworkPath(real)) throw stop('is on a network drive');
    const before = sha256(bytes);
    if (!Object.hasOwn(plan.hashes, file) || before !== plan.hashes[file]) {
      throw stop('changed after the preview');
    }
    if (seen.has(real)) throw stop('is listed twice in the plan');
    seen.add(real);
    let edited: Buffer;
    try {
      edited = editAll(
        bytes,
        plan.changes.filter((c) => c.file === file),
      );
    } catch (error) {
      throw stop(
        `cannot be edited safely: ${error instanceof EditError ? error.message : 'the plan is not valid'}`,
      );
    }
    ready.push({ file, real, bytes, before, edited, after: sha256(edited) });
  }

  const id = await createBackup(options.backupDir, ready);
  const written: typeof ready = [];
  for (const item of ready) {
    try {
      await replaceFile(item.real, item.edited, item.before);
      written.push(item);
    } catch (error) {
      const why = error instanceof ChangedError ? 'it changed after the preview' : reasonOf(error);
      const stuck: string[] = error instanceof DamagedError ? [item.file] : [];
      for (const done of written.reverse()) {
        await replaceFile(done.real, done.bytes, done.after).catch(() => stuck.push(done.file));
      }
      const problem = `Could not update ${show(item.file)}: ${why}.`;
      if (stuck.length) {
        throw new Error(
          `${problem} These files could not be put back: ${stuck.map(show).join(', ')}. Their originals are in backup ${id}. To restore them, run undo with --force.`,
        );
      }
      await markUndone(options.backupDir, id).catch(() => {});
      throw new Error(`${problem} No changes were kept.`);
    }
  }
  return id;
}

type UndoOptions = FixOptions & { id?: string; force?: boolean };

/**
 * Restores a backup. It counts as undone only once every file has its original bytes,
 * so a later call with force can finish the files listed in changedSince.
 * The returned paths are cleaned for display.
 */
export async function undo(options: UndoOptions): Promise<UndoResult> {
  const { id, entries } = await pickBackup(options);
  const result: UndoResult = { restored: [], changedSince: [] };
  for (const entry of entries) {
    const name = show(entry.file);
    try {
      const { state, hash } = await inspect(entry);
      if (state === 'original') continue;
      if (state === 'moved' || (state === 'changed' && !options.force)) {
        result.changedSince.push(name);
        continue;
      }
      await replaceFile(entry.real, entry.bytes, hash);
      result.restored.push(name);
    } catch (error) {
      if (error instanceof ChangedError) {
        result.changedSince.push(name);
        continue;
      }
      const done = result.restored.length
        ? ` Already restored: ${result.restored.join(', ')}.`
        : '';
      const again =
        error instanceof DamagedError
          ? `The file may be incomplete. Its original is in backup ${id}. Run undo again with --force.`
          : 'You can run undo again.';
      throw new Error(`Could not restore ${name}: ${reasonOf(error)}.${done} ${again}`);
    }
  }
  if (!result.changedSince.length) await markUndone(options.backupDir, id);
  return result;
}

/**
 * What undo would do with the same options. Changes nothing. The text is safe to print.
 * Pass the id to undo, so that a fix made in the meantime cannot switch the backup.
 */
export async function planUndo(
  options: UndoOptions,
): Promise<{ id: string; text: string; canRestore: boolean }> {
  const { id, entries, states } = await pickBackup(options);
  const lines = [`Backup ${id}`];
  const add = (title: string, wanted: State) => {
    const files = entries.filter((_, i) => states[i] === wanted);
    if (files.length) lines.push('', title, ...files.map(({ file }) => `  - ${show(file)}`));
  };
  add('Will be restored', 'fixed');
  add(
    options.force
      ? 'Changed or deleted since the fix. Will be restored, and newer edits will be lost'
      : 'Changed or deleted since the fix. Will not be restored',
    'changed',
  );
  add('Now leads to a different file. Will not be restored', 'moved');
  add('Already has its original content', 'original');

  const changed = states.includes('changed');
  if (changed && !options.force) {
    lines.push(
      '',
      'To restore the changed files too and lose those later edits, run: npx overgranted undo --force',
    );
  }
  const canRestore = states.includes('fixed') || (changed && options.force === true);
  return { id, text: lines.join('\n'), canRestore };
}

/** The given backup, or the newest one that still has something to undo. */
async function pickBackup({ backupDir, id }: UndoOptions) {
  const load = async (wanted: string) => {
    const entries = await readBackup(backupDir, wanted);
    const states: State[] = [];
    for (const entry of entries) {
      const { state } = await inspect(entry).catch((error) => {
        throw new Error(`Could not read ${show(entry.file)}: ${reasonOf(error)}.`);
      });
      states.push(state);
    }
    return { id: wanted, entries, states };
  };
  if (id !== undefined) {
    await checkBackup(backupDir, id);
    return load(id);
  }
  let newest: Awaited<ReturnType<typeof load>> | undefined;
  for (const open of await openBackups(backupDir)) {
    const found = await load(open);
    if (found.states.some((state) => state !== 'original')) return found;
    newest ??= found;
  }
  if (!newest) throw new Error('There is no fix to undo.');
  return newest;
}

type State = 'original' | 'fixed' | 'changed' | 'moved';

async function inspect(entry: BackupEntry): Promise<{ state: State; hash: string | null }> {
  const { real, hash } = await currentState(entry.file);
  // Never write through a link that now leads somewhere else.
  if (real !== entry.real) return { state: 'moved', hash };
  if (hash === entry.before) return { state: 'original', hash };
  return { state: hash === entry.after ? 'fixed' : 'changed', hash };
}

async function currentState(file: string): Promise<{ real: string; hash: string | null }> {
  try {
    const { real, bytes } = await readSettings(file);
    return { real, hash: sha256(bytes) };
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
    const folder = await realOrSame(dirname(file));
    return { real: join(folder, basename(file)), hash: null };
  }
}
