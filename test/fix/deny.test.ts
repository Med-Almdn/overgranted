import { describe, expect, test } from 'vitest';
import { addDenyRules } from '../../src/fix/edit.js';

const RULES = ['Read(//**/.env)', 'Read(~/.ssh/**)'];
const add = (text: string, rules = RULES) => addDenyRules(Buffer.from(text), rules).toString();

describe('addDenyRules', () => {
  test.each([
    '{}',
    '{ }',
    '{\n}\n',
    '{"model":"x"}',
    '{\n  "model": "x"\n}\n',
    '{\r\n\t"model": "x",\r\n\t"env": {}\r\n}\r\n',
    '{\n    "permissions": {}\n}',
    '{\n  "permissions": {\n    "allow": ["Bash(ls)"]\n  },\n  "z": [1, 2]\n}\n',
    '{\n  "permissions": {\n    "deny": []\n  }\n}',
    '{\n  "permissions": {\n    "deny": [\n      "WebFetch"\n    ],\n    "allow": []\n  }\n}',
    '{"permissions":{"deny":["a \\" ] } ,","b"],"allow":["x"]}}',
    '\uFEFF{\n  "permissions": { "deny": ["a"] }\n}',
  ])('keeps everything else in %j', (text) => {
    const parse = (value: string) => JSON.parse(value.replace(/^\uFEFF/, ''));
    const before = parse(text);
    const result = add(text);
    expect(parse(result)).toEqual({
      ...before,
      permissions: {
        ...before.permissions,
        deny: [...(before.permissions?.deny ?? []), ...RULES],
      },
    });
    expect(result.startsWith('\uFEFF')).toBe(text.startsWith('\uFEFF'));
    if (text.includes('\r\n')) expect(result.replaceAll('\r\n', '')).not.toContain('\n');
    // Adding the same rules again changes nothing.
    expect(add(result)).toBe(result);
  });

  test('matches the style of a normal settings file', () => {
    expect(add('{\n  "model": "x"\n}\n')).toBe(
      `${JSON.stringify({ model: 'x', permissions: { deny: RULES } }, null, 2)}\n`,
    );
  });

  test.each([
    '[]',
    'null',
    '{"permissions":[]}',
    '{"permissions":null}',
    '{"permissions":{"deny":"a"}}',
    '{"permissions":{},"permissions":{}}',
    '{"permissions":{"deny":[],"deny":[]}}',
    '{ // note\n}',
  ])('refuses %s', (text) => {
    expect(() => add(text)).toThrow();
  });
});
