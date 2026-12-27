#!/usr/bin/env node
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { run } from './run.js';
import { INBOX_URL, sendSummary } from './send.js';

async function ask(question: string): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    // Ctrl+D or Ctrl+C closes the prompt. That counts as no answer.
    return await new Promise((resolve, reject) => {
      prompt.once('close', () => resolve(''));
      prompt.question(question).then(resolve, reject);
    });
  } finally {
    prompt.close();
  }
}

process.exitCode = await run(process.argv.slice(2), {
  home: homedir(),
  cwd: process.cwd(),
  customConfigDir: Boolean(process.env.CLAUDE_CONFIG_DIR),
  out: (text) => console.log(text),
  err: (text) => console.error(text),
  progress: process.stderr.isTTY ? (text) => process.stderr.write(`\r\u001b[2K${text}`) : undefined,
  ask: process.stdin.isTTY && process.stdout.isTTY ? ask : undefined,
  send: INBOX_URL ? sendSummary : undefined,
});
