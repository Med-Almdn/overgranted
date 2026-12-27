import { expect, test } from 'vitest';
import { stripControl } from '../../src/shared/sanitize.js';

test('removes control, bidirectional and invisible characters, and keeps normal text', () => {
  const hidden = [
    0x07, 0x1b, 0x9b, 0xad, 0x34f, 0x61c, 0x115f, 0x17b4, 0x180b, 0x180e, 0x200b, 0x200e, 0x202e,
    0x2066, 0x206a, 0x3164, 0xfe0f, 0xfeff, 0xffa0, 0xe0041,
  ];
  for (const code of hidden) {
    expect(stripControl(`a${String.fromCodePoint(code)}b`), code.toString(16)).toBe('ab');
  }
  expect(stripControl('tab\tline\nعربي é 日本')).toBe('tab\tline\nعربي é 日本');
});
