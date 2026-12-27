import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished } from 'vitest';

/** Made-up secret, joined at runtime so scanners do not flag this file. */
export const FAKE_SECRET = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');

export interface FakeHome {
  home: string;
  project: string;
  managedFile: string;
}

const day = (d: number) => `2026-12-${String(d).padStart(2, '0')}T10:00:00.000Z`;

/** One assistant line in the shape Claude Code writes to its session history. */
export function callLine(tool: string, input: unknown, at: string, cwd: string): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: at,
    cwd,
    sessionId: 'made-up-session',
    message: {
      role: 'assistant',
      content: [
        { type: 'tool_use', id: `toolu_${at}_${JSON.stringify(input)}`, name: tool, input },
      ],
    },
  });
}

/** Creates a temporary home folder and project with made-up settings and history. */
export async function createFakeHome(): Promise<FakeHome> {
  const root = await mkdtemp(join(tmpdir(), 'overgranted-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'work', 'shop');
  const put = async (file: string, value: unknown) => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(
      file,
      typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`,
    );
  };
  await put(join(home, '.claude', 'settings.json'), {
    model: 'opus',
    permissions: {
      allow: [
        'Bash(git status)',
        'Bash(npm run *)',
        'mcp__github__delete_repo',
        'WebFetch(domain:example.com)',
      ],
      deny: ['Read(./secrets/**)'],
    },
  });
  await put(join(project, '.claude', 'settings.json'), {
    permissions: { allow: ['Edit(/src/**)'], ask: ['Bash(git push *)'] },
  });
  await put(join(project, '.claude', 'settings.local.json'), {
    permissions: {
      allow: [
        'Bash(*)',
        `Bash(curl -H "Authorization: Bearer ${FAKE_SECRET}" https://api.example.com)`,
      ],
    },
  });
  await put(join(home, '.claude.json'), {
    mcpServers: { github: { command: 'npx', env: { GITHUB_TOKEN: FAKE_SECRET } } },
    projects: {
      [project]: { mcpServers: { mail: { url: `https://mail.example.com/?key=${FAKE_SECRET}` } } },
    },
  });
  await put(join(project, '.mcp.json'), { mcpServers: { db: { command: 'db-mcp' } } });
  await put(
    join(home, '.claude', 'projects', 'made-up-shop', 'session.jsonl'),
    [
      JSON.stringify({
        type: 'user',
        timestamp: day(1),
        cwd: project,
        message: { role: 'user', content: 'hello' },
      }),
      callLine('Bash', { command: 'git status && npm run build' }, day(2), project),
      callLine('Read', { file_path: join(project, '.env') }, day(3), project),
      callLine(
        'Edit',
        { file_path: join(project, 'src', 'a.ts'), old_string: 'a', new_string: 'b' },
        day(4),
        project,
      ),
      callLine('mcp__github__list_issues', { repo: 'shop' }, day(5), project),
      ...Array.from({ length: 40 }, (_, i) =>
        callLine('Glob', { pattern: `**/*.${i}` }, day(6 + (i % 15)), project),
      ),
      '',
    ].join('\n'),
  );
  return { home, project, managedFile: join(root, 'managed-settings.json') };
}
