import { afterEach, expect, test, vi } from 'vitest';
import { callLine, FAKE_SECRET } from '../fixtures/home.js';
import { ago, createWorld, searches } from '../quality/world.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function busyWorld() {
  const world = await createWorld();
  const at = ago(2);
  await world.write({
    user: {
      permissions: {
        allow: [
          'Bash(*)',
          'Bash(rm zebrafolder/*)',
          'Bash(rm -rf otterfolder *)',
          'Bash(git push falconremote *)',
          'mcp__walrusmail__delete_message',
          `Bash(curl -H "Authorization: Bearer ${FAKE_SECRET}" https://badger.example)`,
          'Bash(giraffe: x *)',
        ],
        deny: ['Read(~/lemur/**)'],
      },
    },
    home: { mcpServers: { walrusmail: {} } },
    history: [
      ...searches(world.project, 30, 20),
      callLine('Bash', { command: 'cat pandaproject/.env' }, at, `${world.project}/pandaproject`),
      callLine('mcp__walrusmail__delete_message', {}, at, world.project),
    ],
  });
  return world;
}

/** Everything in the settings and history that could identify a person or a project. */
const PRIVATE =
  /zebra|otter|falcon|walrus|badger|giraffe|lemur|panda|Bash\(|mcp__|\.claude|[\\/]home|\d{4}-\d\d-\d\d/i;

const block = (out: string) => out.split(/^-{60}$/m)[1] ?? '';

test('the feedback summary holds numbers and problem types, and nothing private', async () => {
  const world = await busyWorld();
  const { code, out } = await world.go(['feedback']);
  expect(code).toBe(0);
  const text = block(out);
  expect(text).toMatch(/^Grade: F, \d+ out of 100$/m);
  expect(text).toMatch(/^Allow rules: 7 \(/m);
  expect(text).toMatch(/^Deny rules: 1$/m);
  expect(text).toMatch(/^MCP servers: 1 \(1 used\)$/m);
  expect(text).toMatch(/^- high, 35 points: Any Bash command is allowed$/m);
  expect(text).toMatch(/Can delete files or resources \(\d rules\)$/m);
  expect(text).not.toMatch(PRIVATE);
  expect(text).not.toContain(world.home);
  expect(out).not.toContain(FAKE_SECRET);
  expect(out).toContain('Nothing was sent.');
});

test('feedback works without settings or history', async () => {
  const world = await createWorld();
  const { code, out } = await world.go(['feedback']);
  expect(code).toBe(0);
  expect(block(out)).toMatch(/^Allow rules: 0$/m);
  expect(block(out)).toMatch(/^History: 0 days, 0 files, 0 actions$/m);
});

test('feedback gives no score when a settings file is damaged', async () => {
  const world = await createWorld({ user: '{"permissions": {"allow": ["Bash(*)",]}}' });
  const text = block((await world.go(['feedback'])).out);
  expect(text).toMatch(/^Grade: \?$/m);
  expect(text).toMatch(/^Warnings: 1$/m);
});

test.each([['--json'], ['--check'], ['--force'], ['--problems'], ['--servers']])(
  'feedback does not accept %s',
  async (flag) => {
    const world = await createWorld();
    expect((await world.go(['feedback', flag])).code).toBe(2);
  },
);
