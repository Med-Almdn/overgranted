import { describe, expect, it } from 'vitest';
import { editSettings } from '../../src/fix/edit.js';

const edit = (text: string, actions: Record<string, 'remove' | 'ask'>) =>
  editSettings(Buffer.from(text), new Map(Object.entries(actions))).toString();

describe('editSettings', () => {
  it('removes entries at the start, middle and end', () => {
    const text =
      '{\n  "permissions": {\n    "allow": [\n      "a",\n      "b",\n      "c"\n    ]\n  }\n}\n';
    expect(edit(text, { a: 'remove' })).toBe(text.replace('      "a",\n', ''));
    expect(edit(text, { b: 'remove' })).toBe(text.replace('      "b",\n', ''));
    expect(edit(text, { c: 'remove' })).toBe(text.replace(',\n      "c"', ''));
    expect(edit(text, { a: 'remove', b: 'remove', c: 'remove' })).toBe(
      '{\n  "permissions": {\n    "allow": []\n  }\n}\n',
    );
  });

  it('keeps CRLF, tabs, a byte order mark and a missing final newline', () => {
    const text =
      '\uFEFF{\r\n\t"permissions": {\r\n\t\t"allow": [\r\n\t\t\t"a",\r\n\t\t\t"b"\r\n\t\t]\r\n\t}\r\n}';
    expect(edit(text, { a: 'ask' })).toBe(
      '\uFEFF{\r\n\t"permissions": {\r\n\t\t"allow": [\r\n\t\t\t"b"\r\n\t\t],\r\n\t\t"ask": [\r\n\t\t\t"a"\r\n\t\t]\r\n\t}\r\n}',
    );
  });

  it('adds to a filled, empty or missing ask list', () => {
    expect(edit('{"permissions":{"allow":["a","b"]}}', { a: 'ask' })).toBe(
      '{"permissions":{"allow":["b"],"ask":["a"]}}',
    );
    expect(edit('{ "permissions": { "ask": [], "allow": ["a"], "deny": [] } }', { a: 'ask' })).toBe(
      '{ "permissions": { "ask": ["a"], "allow": [], "deny": [] } }',
    );
    expect(
      edit('{"permissions": {"allow": ["a", "b"], "ask": [\n  "x"\n]}}', { a: 'ask', b: 'ask' }),
    ).toBe('{"permissions": {"allow": [], "ask": [\n  "x",\n  "a",\n  "b"\n]}}');
  });

  it('removes every copy and never repeats a rule in ask', () => {
    expect(edit('{"permissions":{"allow":["a","b","a"],"ask":[]}}', { a: 'ask' })).toBe(
      '{"permissions":{"allow":["b"],"ask":["a"]}}',
    );
    expect(edit('{"permissions":{"allow":["a","b"],"ask":["a"]}}', { a: 'ask' })).toBe(
      '{"permissions":{"allow":["b"],"ask":["a"]}}',
    );
  });

  it('leaves unrelated text alone, including escapes, number forms and lookalikes', () => {
    const head =
      '{"x": 1.0e2, "allow": ["a"], "s": "\\u00e9 ] } \\" \\\\", "deep": {"permissions": {"allow": ["a"]}}, ';
    expect(edit(`${head}"permissions": {"allow": ["b ]\\"", "\\u0061"]}}`, { a: 'ask' })).toBe(
      `${head}"permissions": {"allow": ["b ]\\""], "ask": ["\\u0061"]}}`,
    );
  });

  it.each([
    ['broken JSON', '{"permissions": {"allow": ["a"],}}'],
    ['comments', '{/* x */"permissions": {"allow": ["a"]}}'],
    ['repeated keys', '{"permissions":{"allow":["b"],"allow":["a"]}}'],
    ['a strange ask value', '{"permissions":{"allow":["a"],"ask":"x"}}'],
    ['a missing rule', '{"permissions":{"allow":["b"]}}'],
  ])('refuses %s', (_name, text) => {
    expect(() => edit(text, { a: 'ask' })).toThrow();
  });

  it('refuses text that is not UTF-8', () => {
    const bytes = Buffer.concat([
      Buffer.from('{"permissions":{"allow":["a"]},"x":"'),
      Buffer.from([0xff]),
      Buffer.from('"}'),
    ]);
    expect(() => editSettings(bytes, new Map([['a', 'remove']]))).toThrow('UTF-8');
  });
});
