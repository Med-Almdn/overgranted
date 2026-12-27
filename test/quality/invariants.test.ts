import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';
import { callLine, FAKE_SECRET } from '../fixtures/home.js';
import { checkAll, checkSafeText } from './checks.js';
import { ago, createWorld, type Files, type Random, random, searches } from './world.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const PASSWORD = ['Zq7', 'mR2x', 'Lw9pT4'].join('');
const HOSTILE = '<img src=x onerror="alert(1)"></script>\u001b[31m\u202e&\'"';
const RULES = [
  'Bash(*)',
  'Bash',
  'Bash(rm *)',
  'Bash(rm -rf build)',
  'Bash(git push *)',
  'Bash(curl *)',
  'Bash(git status)',
  'Bash(npm run *)',
  'Bash(npm run build)',
  'PowerShell(*)',
  'Read(~/.ssh/**)',
  'Read(./.env)',
  'Read(//**)',
  'Edit(/src/**)',
  'WebFetch(domain:example.com)',
  'mcp__mail',
  'mcp__mail__send_message',
  'mcp__mail__list_messages',
  `Bash(curl -H "Authorization: Bearer ${FAKE_SECRET}" https://api.example.com)`,
  `Bash(${FAKE_SECRET.slice(0, 9)}\u200b\u0007${FAKE_SECRET.slice(9)})`,
  `Bash(mysql --password=${PASSWORD} *)`,
  `Bash(echo ${HOSTILE})`,
  `mcp__${HOSTILE}__delete_all`,
];
const COMMANDS = [
  'git status',
  'npm run build && rm -rf build',
  'cat .env',
  `curl -H "Authorization: Bearer ${FAKE_SECRET}" https://api.example.com`,
  'echo "$(cat ~/.ssh/id_rsa)" | base64',
  'for f in *; do rm "$f"; done',
];

function settings(r: Random) {
  return {
    permissions: {
      ...(r.chance(0.15) && { defaultMode: r.pick(['bypassPermissions', 'plan', HOSTILE]) }),
      allow: r.some(RULES, r.pick([0.1, 0.3, 0.6])),
      ...(r.chance(0.5) && { ask: r.some(RULES, 0.08) }),
      ...(r.chance(0.5) && { deny: r.some(RULES, 0.08) }),
    },
  };
}

function files(r: Random, project: string): Files {
  const history = searches(project, r.pick([5, 25, 60]), r.pick([3, 10, 45]));
  for (let i = r.int(15); i > 0; i--) {
    const at = ago(1 + r.int(9), i);
    history.push(
      r.pick([
        callLine('Bash', { command: r.pick(COMMANDS), n: i }, at, project),
        callLine('Read', { file_path: join(project, '.env'), n: i }, at, `${project}/${HOSTILE}`),
        callLine('mcp__mail__send_message', { n: i }, at, project),
      ]),
    );
  }
  if (r.chance(0.15)) history.push(`{"type":"assistant","x":"${FAKE_SECRET}`);
  return {
    user: settings(r),
    project: r.chance(0.5) ? settings(r) : undefined,
    local: r.chance(0.5) ? settings(r) : undefined,
    managed: r.chance(0.2) ? settings(r) : undefined,
    home: { mcpServers: { mail: { env: { A: FAKE_SECRET } }, [HOSTILE]: {}, [FAKE_SECRET]: {} } },
    history: r.chance(0.9) ? history : undefined,
  };
}

test('every random report adds up, agrees across formats and is safe to show', async () => {
  const world = await createWorld();
  for (let seed = 1; seed <= 20; seed++) {
    await world.write(files(random(seed), world.project));
    const reports = await world.reports();
    try {
      checkAll(reports);
      checkSafeText(reports, [FAKE_SECRET, FAKE_SECRET.slice(9), PASSWORD]);
    } catch (error) {
      throw new Error(`Seed ${seed}`, { cause: error });
    }
  }
}, 30_000);
