#!/usr/bin/env node
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { run } from './run.js';

async function ask(question: string): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await prompt.question(question);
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
  ask: process.stdin.isTTY && process.stdout.isTTY ? ask : undefined,
});
