import { describe, expect, test } from 'vitest';
import { render } from '../../src/report/index.js';
import { buildView } from '../../src/report/model.js';
import { cells, renderTerminal, shorten, supportsColor } from '../../src/report/terminal.js';
import type { Format } from '../../src/types.js';
import { FAKE_SECRET } from '../fixtures/home.js';
import {
  busy,
  clean,
  daysAgo,
  many,
  noHistory,
  rule,
  type Sample,
  sample,
  unsure,
  used,
} from './sample.js';

const FORMATS: Format[] = ['terminal', 'json'];
const show = (data: Sample, format: Format) =>
  render(data.collected, data.matched, data.assessment, format);
/** With every problem explained and every server listed. */
const full = ({ collected, matched, assessment }: Sample) =>
  render(collected, matched, assessment, 'terminal', { allProblems: true, allServers: true });
const json = (data: Sample) => JSON.parse(show(data, 'json'));
const flat = (text: string) => text.replace(/\s+/g, ' ');

/** Untrusted text in every place that can hold it. */
function hostile(text: string): Sample {
  const target = rule(`Bash(echo ${text})`, { file: `/work/${text}/settings.json` });
  return sample(
    [used(target, 0)],
    [
      {
        id: `finding:${target.id}`,
        severity: 'high',
        title: `Title ${text}`,
        reason: `Reason ${text}`,
        points: 25,
        ruleIds: [target.id],
        suggestion: 'remove',
      },
    ],
    {
      defaultMode: text,
      servers: [{ name: text, scope: 'user', file: `/home/${text}` }],
      warnings: [`Warning ${text}`],
    },
    { [text]: 0 },
  );
}

describe('all formats', () => {
  test.each(FORMATS)('%s hides secrets everywhere, including rule ids', (format) => {
    expect(show(hostile(FAKE_SECRET), format)).not.toContain(FAKE_SECRET);
    const split = `${FAKE_SECRET.slice(0, 9)}\u200b\u0007${FAKE_SECRET.slice(9)}`;
    const output = show(hostile(split), format);
    expect(output).not.toContain(FAKE_SECRET);
    expect(output).not.toContain(FAKE_SECRET.slice(9));
  });

  test.each(FORMATS)('%s removes control characters', (format) => {
    const output = show(hostile('a\u001b]0;title\u0007\u001b[2J\u202eb\nc'), format);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: checks that none are left
    expect(output).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e]/);
    expect(output).not.toContain('\\u001b');
  });

  test.each(FORMATS)('%s claims nothing about use without history', (format) => {
    const output = show(noHistory(), format);
    expect(output).not.toMatch(/not used/i);
    expect(output).not.toContain('never used');
    if (format !== 'json') expect(flat(output)).toContain('No history was found');
  });

  test.each(FORMATS)('%s states the limits', (format) => {
    if (format === 'terminal') {
      expect(flat(show(clean(), format))).toContain('Some actions leave no record');
    }
    const output = flat(format === 'terminal' ? full(clean()) : show(clean(), format));
    expect(output).toContain('Old sessions may have been deleted');
    expect(output).toContain('without leaving a record');
    expect(output).toContain('WebFetch rule');
  });
});

describe('model', () => {
  test('one certain use makes a rule used, even when other calls are unsure', () => {
    const some = { ...unsure(rule('Bash(b *)')), count: 3 };
    const data = sample([unsure(rule('Bash(a *)')), some]);
    expect(json(data).counts).toMatchObject({ used: 1, notUsed: 0, couldNotTell: 1 });
    expect(json(data).rules[0]).toMatchObject({
      status: 'could-not-tell',
      count: null,
      atLeast: false,
    });
    expect(json(data).rules[1]).toMatchObject({ status: 'used', count: 3, atLeast: true });
  });

  test('the period runs until now, not until the last call', () => {
    const data = clean();
    data.collected.history = {
      from: '2026-01-01T00:00:00Z',
      to: '2026-01-05T00:00:00Z',
      files: 1,
      skippedLines: 0,
    };
    const now = new Date('2026-01-31T00:00:00Z');
    const view = buildView(data.collected, data.matched, data.assessment, now);
    expect(view.period).toBe('in the last 30 days');
  });

  test('unreadable dates do not break the report', () => {
    const data = clean();
    data.collected.history.from = 'not a date';
    expect(show(data, 'terminal')).toContain('in the history that was found');
    expect(show(data, 'terminal')).not.toContain('Invalid Date');
  });

  test('a server without calls is not described as unused', () => {
    const data = busy();
    data.collected.calls = Array.from({ length: 20 }, () => data.collected.calls[0] as never);
    expect(flat(show(data, 'terminal'))).not.toMatch(
      /servers?[^.]* unused|servers?[^.]* not used/i,
    );
    const output = flat(full(data));
    expect(output).toContain('No calls found in the last 30 days');
    expect(output).toContain('so a new one can show no calls');
  });

  test('the terminal sums up MCP servers, and lists all of them when asked', () => {
    const data = sample([], [], {
      servers: Array.from({ length: 1000 }, (_, i) => ({
        name: `server-${i}-end`,
        scope: 'user' as const,
        file: '/x',
      })),
    });
    const listed = (text: string) => new Set(text.match(/server-\d+-end/g)).size;
    const short = show(data, 'terminal');
    expect(listed(short)).toBe(0);
    expect(short).toContain('1000 MCP servers configured');
    expect(short).toContain('npx overgranted --servers');
    expect(listed(full(data))).toBe(1000);
    expect(full(data)).not.toContain('--servers');
    expect(listed(show(data, 'json'))).toBe(1000);
  });

  test('odd server names are looked up safely', () => {
    const data = sample([], [], {
      servers: [{ name: 'constructor', scope: 'user', file: '/x' }],
    });
    expect(json(data).mcpServers[0]).toMatchObject({ status: 'could-not-tell', count: null });
  });

  test('managed rules do not count as fixable', () => {
    const managed = rule('Bash(ssh *)', { scope: 'managed' });
    const data = sample(
      [used(managed, 0)],
      [
        {
          id: 'x',
          severity: 'medium',
          title: 'T',
          reason: 'R',
          points: 10,
          ruleIds: [managed.id],
          suggestion: 'remove',
        },
      ],
    );
    expect(json(data).fixable).toBe(0);
    expect(full(data)).toContain('Set by your organization');
    expect(show(data, 'terminal')).not.toContain('overgranted fix');
  });
});

describe('certainty', () => {
  const visible = (data: Sample) => [flat(show(data, 'terminal')), flat(full(data))];

  test('incomplete history is said near the top and nothing is called unused', () => {
    const data = sample(
      [used(rule('Bash(a)'), 0), used(rule('Bash(b)'), 2)],
      [],
      {
        servers: [{ name: 'mail', scope: 'user', file: '/x' }],
        history: { from: daysAgo(29.5), files: 3, skippedLines: 0, incomplete: true },
      },
      { mail: 0 },
    );
    for (const output of visible(data)) {
      expect(output).toContain('Some history could not be read, so nothing is called unused.');
      expect(output).not.toMatch(/not used/i);
    }
    const report = json(data);
    expect(report.history.incomplete).toBe(true);
    expect(report.counts).toMatchObject({ used: 1, notUsed: 0, couldNotTell: 1 });
    expect(report.mcpServers[0]).toMatchObject({ status: 'could-not-tell', count: null });
  });

  test('"could not tell" is explained', () => {
    expect(flat(full(busy()))).toContain('at least 20 recorded actions over 7 days');
    expect(show(busy(), 'terminal')).toContain('npx overgranted --problems');
    for (const output of visible(clean())) expect(output).not.toContain('20 recorded actions');
  });

  test('grade A is neutral when more than half of the rules are unsure', () => {
    const [a, b] = [rule('Bash(a)'), rule('Bash(b)')];
    for (const output of visible(sample([unsure(a), unsure(b), used(rule('Bash(c)'), 1)]))) {
      expect(output).not.toMatch(/access is well limited/i);
      expect(output).toMatch(/not enough history to be certain/i);
    }
    for (const output of visible(sample([unsure(a), used(b, 1)]))) {
      expect(output).toMatch(/access is well limited/i);
    }
  });

  test.each(['any-command', 'any-command-unused'])('%s explains what removing does', (id) => {
    const any = rule('Bash(*)');
    const finding = { severity: 'high', title: 'T', reason: 'R', points: 30 } as const;
    const data = sample(
      [used(any, 1)],
      [{ ...finding, id, ruleIds: [any.id], suggestion: 'remove' }],
    );
    expect(flat(full(data))).toContain('Remove this rule. Narrower rules you have keep working.');
  });
});

describe('terminal', () => {
  test.each([
    ['busy', busy],
    ['clean', clean],
    ['no history', noHistory],
    ['many', many],
    ['wide characters', () => hostile('設定'.repeat(60))],
  ])('%s fits in 80 columns', (_name, make) => {
    for (const line of `${show(make(), 'terminal')}${full(make())}`.split('\n')) {
      expect(cells(line)).toBeLessThanOrEqual(80);
    }
  });

  test('leads with the grade and the most serious problem', () => {
    const output = show(busy(), 'terminal');
    expect(output.indexOf('Grade F')).toBeLessThan(output.indexOf('Any command is allowed'));
    expect(output.indexOf('HIGH')).toBeLessThan(output.indexOf('MEDIUM'));
    expect(output.indexOf('MEDIUM')).toBeLessThan(output.indexOf('LOW'));
  });

  test('offers the fix command only when something is fixable', () => {
    expect(show(busy(), 'terminal')).toContain('npx overgranted fix');
    expect(show(clean(), 'terminal')).not.toContain('overgranted fix');
  });

  test('says how many problems are not shown, and explains all when asked', () => {
    const data = many();
    const count = data.assessment.findings.length;
    const starts = /^ {2}(?:HIGH|MEDIUM|LOW) /gm;
    const short = show(data, 'terminal');
    expect(short.match(starts)).toHaveLength(10);
    expect(short).toContain(`and ${count - 10} more problems`);
    expect(full(data).match(starts)).toHaveLength(count);
    expect(full(data)).not.toMatch(/more problem|--problems/);
  });

  test('gives each problem one line with the rule or file next to it', () => {
    const rules = [rule('Bash(rm *)'), rule('Bash(a)'), rule('Bash(b)')];
    const base = { severity: 'medium', reason: 'Because.', points: 5 } as const;
    const data = sample(
      rules.map((item) => used(item, 1)),
      [
        { ...base, id: 'risky-1', title: 'Can delete files: Bash(rm *)', ruleIds: ['r0'] },
        { ...base, id: 'unused-rules', title: '2 others', ruleIds: [] },
        {
          ...base,
          id: 'sensitive-read-env',
          title: 'Claude read an environment file (.env) 7 times',
          ruleIds: [],
          denyRules: ['Read(//**/.env)'],
        },
      ],
    );
    const [first, second] = data.assessment.findings;
    if (first) first.ruleIds = [rules[0]?.id ?? ''];
    if (second) second.ruleIds = [rules[1]?.id ?? '', rules[2]?.id ?? ''];
    const output = show(data, 'terminal');
    expect(output).toContain('3 problems: 3 medium');
    expect(output).toMatch(/-5 {2}Can delete files +Bash\(rm \*\)$/m);
    expect(output).toMatch(/-5 {2}2 others +Bash\(a\) \+1$/m);
    expect(output).toMatch(/-5 {2}Claude read an environment file 7 times +\.env$/m);
    expect(output).not.toContain('Because.');
    expect(full(data)).toContain('Because.');
  });

  test('a clean report is short', () => {
    expect(show(clean(), 'terminal').split('\n').length).toBeLessThan(15);
  });

  test('color changes only the color', () => {
    const data = busy();
    const view = buildView(data.collected, data.matched, data.assessment);
    const colored = renderTerminal(view, {}, true);
    expect(colored).toContain('\u001b[');
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strips the color codes
    expect(colored.replace(/\u001b\[\d+m/g, '')).toBe(renderTerminal(view, {}, false));
  });

  test('color needs a terminal and respects NO_COLOR', () => {
    const before = process.env.NO_COLOR;
    const stream = (isTTY: boolean) =>
      ({ isTTY, hasColors: () => true }) as unknown as NodeJS.WriteStream;
    try {
      delete process.env.NO_COLOR;
      expect(supportsColor(stream(true))).toBe(true);
      expect(supportsColor(stream(false))).toBe(false);
      process.env.NO_COLOR = '1';
      expect(supportsColor(stream(true))).toBe(false);
    } finally {
      if (before === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = before;
    }
  });

  test('shorten keeps both ends', () => {
    expect(shorten('abcdefghijklmnop', 10)).toBe('abcde...op');
  });
});

describe('json', () => {
  test('has the documented shape', () => {
    const report = json(busy());
    expect(Object.keys(report)).toEqual([
      'schemaVersion',
      'tool',
      'grade',
      'score',
      'defaultMode',
      'history',
      'counts',
      'findings',
      'rules',
      'mcpServers',
      'fixable',
      'warnings',
      'limits',
    ]);
    expect(report).toMatchObject({ schemaVersion: 1, grade: 'F', score: 31, fixable: 12 });
    expect(report.counts).toEqual({
      allow: 15,
      used: 2,
      notUsed: 12,
      couldNotTell: 1,
      ask: 1,
      deny: 1,
    });
    expect(report.mcpServers[0]).toMatchObject({ scopes: ['user', 'project'], count: 41 });
    const ids = new Set(report.rules.map((entry: { id: string }) => entry.id));
    for (const finding of report.findings) {
      for (const id of finding.ruleIds) expect(ids.has(id)).toBe(true);
    }
  });
});

describe('details', () => {
  test('the wrong-folder warning comes before the problems', () => {
    const warning = "Run this in the project's main folder: /work/shop.";
    const report = { ...busy() };
    report.collected = { ...report.collected, warnings: [warning] };
    const text = show(report, 'terminal').replace(/\s+/g, ' ');
    expect(text.indexOf(warning)).toBeGreaterThan(-1);
    expect(text.indexOf(warning)).toBeLessThan(text.indexOf('HIGH'));
  });

  test('sensitive reads list projects and dates, safely', () => {
    const data = sample(
      [],
      [
        {
          id: 'sensitive-read-env',
          severity: 'medium',
          title: 'Claude read an environment file (.env) 7 times',
          reason: 'Made up.',
          points: 5,
          ruleIds: [],
          places: [
            {
              project: 'shop<b>\u202e',
              count: 6,
              from: '2026-12-01T10:00:00Z',
              to: '2026-12-05T10:00:00Z',
            },
            { project: 'api', count: 1 },
          ],
        },
      ],
    );
    expect(flat(full(data))).toContain('shop<b>: 6 times, 1 Dec 2026 to 5 Dec 2026');
    expect(flat(full(data))).toContain('api: 1 time, date unknown');
    expect(json(data).findings[0].places[1]).toEqual({
      project: 'api',
      count: 1,
      from: null,
      to: null,
    });
  });
});
