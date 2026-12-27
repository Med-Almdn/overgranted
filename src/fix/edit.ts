/** The file cannot be edited safely. The message never holds file contents. */
export class EditError extends Error {}

export type Action = 'remove' | 'ask';
type Json = Record<string, unknown>;

interface Span {
  start: number;
  end: number;
}
interface Member {
  name: string;
  key: Span;
  value: Span;
}

const BOM = '\uFEFF';

// These scanners run only on text that JSON.parse has already accepted.
function skipSpace(text: string, at: number): number {
  let i = at;
  while (' \t\r\n'.includes(text[i] ?? 'x')) i++;
  return i;
}

function skipString(text: string, at: number): number {
  let i = at + 1;
  while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
  return i + 1;
}

function skipValue(text: string, at: number): number {
  let i = at;
  if (text[i] === '"') return skipString(text, i);
  if (text[i] !== '{' && text[i] !== '[') {
    while (i < text.length && !',]} \t\r\n'.includes(text[i] ?? '')) i++;
    return i;
  }
  let depth = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      i = skipString(text, i);
      continue;
    }
    i++;
    if (c === '{' || c === '[') depth++;
    else if ((c === '}' || c === ']') && --depth === 0) break;
  }
  return i;
}

function elements(text: string, array: Span): Span[] {
  const found: Span[] = [];
  let i = skipSpace(text, array.start + 1);
  while (i < array.end - 1) {
    const end = skipValue(text, i);
    found.push({ start: i, end });
    i = skipSpace(text, skipSpace(text, end) + 1);
  }
  return found;
}

function members(text: string, object: Span): Member[] {
  const found: Member[] = [];
  let i = skipSpace(text, object.start + 1);
  while (i < object.end - 1) {
    const key = { start: i, end: skipString(text, i) };
    const start = skipSpace(text, skipSpace(text, key.end) + 1);
    const value = { start, end: skipValue(text, start) };
    found.push({ name: JSON.parse(text.slice(key.start, key.end)), key, value });
    i = skipSpace(text, skipSpace(text, value.end) + 1);
  }
  return found;
}

function only(list: Member[], name: string): Member | undefined {
  const same = list.filter((m) => m.name === name);
  if (same.length > 1) throw new EditError(`"${name}" appears more than once`);
  return same[0];
}

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseRoot(bytes: Buffer): { bom: string; text: string; root: unknown } {
  const full = bytes.toString('utf8');
  if (!Buffer.from(full, 'utf8').equals(bytes)) throw new EditError('it is not valid UTF-8 text');
  const bom = full.startsWith(BOM) ? BOM : '';
  const text = full.slice(bom.length);
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    // The parser's own message can quote the file, so it is dropped.
    throw new EditError('it is not valid JSON');
  }
  return { bom, text, root };
}

function parse(bytes: Buffer): { bom: string; text: string; root: Json; permissions: Json } {
  const { bom, text, root } = parseRoot(bytes);
  const permissions = isObject(root) ? root.permissions : undefined;
  if (!isObject(root) || !isObject(permissions) || !Array.isArray(permissions.allow)) {
    throw new EditError('it has no list of allow rules');
  }
  if (Object.hasOwn(permissions, 'ask') && !Array.isArray(permissions.ask)) {
    throw new EditError('its "ask" setting is not a list');
  }
  return { bom, text, root, permissions };
}

export function allowRules(bytes: Buffer): Set<unknown> {
  return new Set(parse(bytes).permissions.allow as unknown[]);
}

/** Removes allow rules or moves them to ask, leaving every other byte alone. */
export function editSettings(bytes: Buffer, actions: Map<string, Action>): Buffer {
  const { bom, text, root, permissions } = parse(bytes);
  const allowBefore = permissions.allow as unknown[];
  const askBefore = (permissions.ask ?? []) as unknown[];
  for (const raw of actions.keys()) {
    if (!allowBefore.includes(raw)) throw new EditError('a planned rule is no longer allowed');
  }

  const whole = { start: skipSpace(text, 0), end: text.length };
  whole.end = skipValue(text, whole.start);
  const block = only(members(text, whole), 'permissions');
  const inside = block ? members(text, block.value) : [];
  const allow = only(inside, 'allow');
  const ask = only(inside, 'ask');
  if (!allow) throw new EditError('it has no list of allow rules');

  const items = elements(text, allow.value);
  const kept: number[] = [];
  const moved = new Map<string, string>();
  allowBefore.forEach((value, i) => {
    const action = typeof value === 'string' ? actions.get(value) : undefined;
    const item = items[i];
    if (!action) kept.push(i);
    else if (action === 'ask' && item && !askBefore.includes(value) && !moved.has(String(value))) {
      moved.set(String(value), text.slice(item.start, item.end));
    }
  });

  // Copy the file's own spacing.
  const at = (i: number) => items[i] as Span;
  const lead = text.slice(allow.value.start + 1, at(0).start);
  const tail = text.slice(at(items.length - 1).end, allow.value.end - 1);
  const colon = text.slice(allow.key.end, allow.value.start);
  const tight = /\s/.test(colon) ? ' ' : '';
  const comma =
    items.length > 1 ? text.slice(at(0).end, at(1).start) : `,${/\n/.test(lead) ? lead : tight}`;

  const edits: (Span & { with: string })[] = [];
  if (kept.length < items.length) {
    const body = kept
      .map(
        (i, n) =>
          (n ? text.slice(at(i - 1).end, at(i).start) : '') + text.slice(at(i).start, at(i).end),
      )
      .join('');
    edits.push({ ...allow.value, with: kept.length ? `[${lead}${body}${tail}]` : '[]' });
  }
  if (moved.size) {
    const added = [...moved.values()];
    const list = `[${lead}${added.join(comma)}${tail}]`;
    const old = ask ? elements(text, ask.value) : [];
    const last = old.at(-1);
    if (ask && last) {
      const previous = old.at(-2);
      const askLead = text.slice(ask.value.start + 1, last.start);
      const join = previous
        ? text.slice(previous.end, last.start)
        : `,${/\n/.test(askLead) ? askLead : tight}`;
      edits.push({ start: last.end, end: last.end, with: added.map((a) => join + a).join('') });
    } else if (ask) {
      edits.push({ ...ask.value, with: list });
    } else {
      let from = allow.key.start;
      while (/\s/.test(text[from - 1] ?? 'x')) from--;
      const gap = text.slice(from, allow.key.start);
      const end = allow.value.end;
      const start = `,${/\n/.test(gap) ? gap : tight}"ask"${colon}`;
      edits.push({ start: end, end, with: start + list });
    }
  }

  // Stable sort: an insertion at the end of allow lands after its replacement.
  edits.sort((a, b) => a.start - b.start);
  let result = '';
  let done = 0;
  for (const e of edits) {
    result += text.slice(done, e.start) + e.with;
    done = e.end;
  }
  result += text.slice(done);

  // Build the expected value separately, then require an exact match.
  const expected: [string, unknown][] = [];
  const askAfter = [...askBefore, ...moved.keys()];
  for (const [key, value] of Object.entries(permissions)) {
    if (key === 'allow') {
      expected.push([key, allowBefore.filter((v) => !actions.has(v as string))]);
      if (!ask && moved.size) expected.push(['ask', askAfter]);
    } else expected.push([key, key === 'ask' ? askAfter : value]);
  }
  root.permissions = Object.fromEntries(expected);
  let same = false;
  try {
    same = JSON.stringify(JSON.parse(result)) === JSON.stringify(root);
  } catch {}
  if (!same) throw new EditError('the edit could not be verified');
  return Buffer.from(bom + result, 'utf8');
}

/** Adds deny rules at the end of the list, leaving every other byte alone. */
export function addDenyRules(bytes: Buffer, rules: string[]): Buffer {
  const { bom, text, root } = parseRoot(bytes);
  if (!isObject(root)) throw new EditError('it is not a settings object');
  const hasPermissions = Object.hasOwn(root, 'permissions');
  const permissions = hasPermissions ? root.permissions : {};
  if (!isObject(permissions)) throw new EditError('its "permissions" setting is not an object');
  const hasDeny = Object.hasOwn(permissions, 'deny');
  const before = hasDeny ? permissions.deny : [];
  if (!Array.isArray(before)) throw new EditError('its "deny" setting is not a list');
  const added = [...new Set(rules)].filter((rule) => !before.includes(rule));
  if (!added.length) return bytes;

  const start = skipSpace(text, 0);
  const whole = { start, end: skipValue(text, start) };
  const top = members(text, whole);
  const block = only(top, 'permissions');
  const list = block && only(members(text, block.value), 'deny');

  const line = text.includes('\r\n') ? '\r\n' : '\n';
  const oneLine = !text.trim().includes('\n') && top.length > 0;
  const unit = /^\s*\n([ \t]+)$/.exec(text.slice(start + 1, top[0]?.key.start ?? 0))?.[1] ?? '  ';
  const row = (depth: number) => (oneLine ? '' : line + unit.repeat(depth));
  const values = added.map((rule) => JSON.stringify(rule));
  const array = `[${row(3)}${values.join(`,${row(3) || ' '}`)}${row(2)}]`;

  /** Adds items at the end of an object or array that sits `depth` levels deep. */
  const append = (span: Span, items: Span[], depth: number, extra: string[]) => {
    const first = items[0];
    const last = items.at(-1);
    if (!first || !last) {
      const body = extra.join(`,${row(depth + 1) || ' '}`);
      const inner = row(depth + 1) + body + row(depth);
      return text.slice(0, span.start + 1) + inner + text.slice(span.end - 1);
    }
    const lead = text.slice(span.start + 1, first.start);
    const gap = `,${lead.includes('\n') ? lead : ' '}`;
    return text.slice(0, last.end) + extra.map((e) => gap + e).join('') + text.slice(last.end);
  };
  const spans = (object: Span) =>
    members(text, object).map(({ key, value }) => ({ start: key.start, end: value.end }));

  let result: string;
  if (list) result = append(list.value, elements(text, list.value), 2, values);
  else if (block) result = append(block.value, spans(block.value), 1, [`"deny": ${array}`]);
  else {
    const value = `"permissions": {${row(2)}"deny": ${array}${row(1)}}`;
    result = append(whole, spans(whole), 0, [value]);
  }

  // Build the expected value separately, then require an exact match.
  root.permissions = { ...permissions, deny: [...before, ...added] };
  let same = false;
  try {
    same = JSON.stringify(JSON.parse(result)) === JSON.stringify(root);
  } catch {}
  if (!same) throw new EditError('the edit could not be verified');
  return Buffer.from(bom + result, 'utf8');
}
