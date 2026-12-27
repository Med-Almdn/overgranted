import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const NETWORK =
  /from '(?:node:)?(?:https?|http2|net|tls|dgram|dns|child_process|worker_threads)(?:\/[a-z]+)?'|\bfetch\(|\bWebSocket\b|\bXMLHttpRequest\b|\bimport\(/;

test('the source has no network code and starts no other programs', async () => {
  const names = await readdir('src', { recursive: true });
  const files = names.filter((name) => name.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(10);
  for (const file of files) {
    expect(NETWORK.exec(await readFile(join('src', file), 'utf8'))?.[0], file).toBeUndefined();
  }
});
