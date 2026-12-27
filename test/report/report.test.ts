import { createHash } from 'node:crypto';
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

const FORMATS: Format[] = ['terminal', 'html', 'json'];
const show = (data: Sample, format: Format) =>
  render(data.collected, data.matched, data.assessment, format);
const json = (data: Sample) => JSON.parse(show(data, 'json'));
const cardOf = (html: string) => /<svg[\s\S]*<\/svg>/.exec(html)?.[0] ?? '';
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
    const output = flat(show(clean(), format));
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
    expect(show(data, 'html')).toContain('at least 3 times');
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
    expect(show(data, 'html')).not.toContain('Invalid Date');
  });

  test('a server without calls is not described as unused', () => {
    const data = busy();
    data.collected.calls = Array.from({ length: 20 }, () => data.collected.calls[0] as never);
    for (const output of [show(data, 'terminal'), show(data, 'html')]) {
      expect(flat(output)).toContain('No calls found in the last 30 days');
      expect(flat(output)).toContain('so a new one can show no calls');
    }
  });

  test('the terminal shows 20 MCP servers, or all of them when asked', () => {
    const make = (count: number) =>
      sample([], [], {
        servers: Array.from({ length: count }, (_, i) => ({
          name: `server-${i}-end`,
          scope: 'user' as const,
          file: '/x',
        })),
      });
    const listed = (text: string) => new Set(text.match(/server-\d+-end/g)).size;
    expect(show(make(20), 'terminal')).not.toContain('--servers');
    const { collected, matched, assessment } = make(1000);
    const short = render(collected, matched, assessment, 'terminal');
    expect(listed(short)).toBe(20);
    expect(short).toContain('and 980 more. List them all with: npx overgranted --servers');
    const full = render(collected, matched, assessment, 'terminal', { allServers: true });
    expect(listed(full)).toBe(1000);
    expect(full).not.toContain('--servers');
    expect(listed(show(make(1000), 'html'))).toBe(1000);
    expect(listed(show(make(1000), 'json'))).toBe(1000);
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
    expect(show(data, 'terminal')).toContain('Set by your organization');
    expect(show(data, 'terminal')).not.toContain('overgranted fix');
  });
});

describe('certainty', () => {
  const visible = (data: Sample) =>
    (['terminal', 'html'] as const).map((format) => flat(show(data, format)));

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

  test('each rule has its own period', () => {
    const data = sample([{ ...used(rule('Bash(a)'), 0), since: daysAgo(11.5) }]);
    expect(show(data, 'html')).toContain('<td>Not used in the last 12 days</td>');
    expect(json(data).rules[0]).not.toHaveProperty('period');
  });

  test('"could not tell" is explained', () => {
    for (const output of visible(busy())) {
      expect(output).toContain('at least 20 recorded actions over 7 days');
    }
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
    for (const output of visible(data)) {
      expect(output).toContain(
        'Remove this rule. Claude will then ask before commands your other rules do not cover.',
      );
    }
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
    for (const line of show(make(), 'terminal').split('\n')) {
      expect(cells(line)).toBeLessThanOrEqual(80);
    }
  });

  test('leads with the grade and the most serious problem', () => {
    const output = show(busy(), 'terminal');
    expect(output.indexOf('Grade F')).toBeLessThan(output.indexOf('Any command is allowed'));
    expect(output.indexOf('HIGH')).toBeLessThan(output.indexOf('MEDIUM'));
    expect(output.indexOf('MEDIUM')).toBeLessThan(output.indexOf('LOW'));
  });

  test('ends with the fix command only when something is fixable', () => {
    expect(show(busy(), 'terminal').trimEnd().endsWith('npx overgranted fix')).toBe(true);
    expect(show(clean(), 'terminal')).not.toContain('overgranted fix');
  });

  test('says how many problems are not shown', () => {
    expect(show(many(), 'terminal')).toContain('14 more problems');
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

describe('html', () => {
  test('escapes untrusted text', () => {
    const html = show(hostile(`"><img src=x onerror='alert(1)'></script><script>&`), 'html');
    expect(html).not.toContain('<img');
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html.match(/<\/script/g)).toHaveLength(1);
    expect(html).toContain('&lt;img src=x onerror=&#39;alert(1)&#39;&gt;');
  });

  test('the policy allows exactly the inline style and script', () => {
    const html = show(busy(), 'html');
    const csp = /Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? '';
    const sha = (text = '') => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(`script-src ${sha(/<script>([\s\S]*?)<\/script>/.exec(html)?.[1])};`);
    expect(csp).toContain(`style-src ${sha(/<style>([\s\S]*?)<\/style>/.exec(html)?.[1])};`);
    expect(csp).not.toContain('unsafe');
    expect(html).not.toMatch(/ style="| on[a-z]+="/);
  });

  test('has the mark the CLI looks for near the start', () => {
    const mark = '<meta name="generator" content="overgranted">';
    expect(show(busy(), 'html').slice(0, 4000)).toContain(mark);
  });

  test('loads nothing from outside', () => {
    const html = show(clean(), 'html').replace('xmlns="http://www.w3.org/2000/svg"', '');
    expect(html).not.toMatch(/https?:|url\(|@import|src="/);
  });

  test('the card has only the grade, score, counts and tool name', () => {
    const card = cardOf(show(busy(), 'html'));
    const texts = [...card.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((found) => found[1]);
    expect(texts).toEqual([
      'overgranted',
      'Claude Code permissions',
      'F',
      '31 out of 100',
      '15',
      'permissions allowed',
      '2+',
      'used in the last 30 days',
      '5',
      'problems found',
      'A',
      'B',
      'C',
      'D',
      'F',
    ]);
    expect(card).toContain('viewBox="0 0 1200 630"');
    expect(cardOf(show(hostile('private-name'), 'html'))).not.toContain('private-name');
  });

  test('the wrong-folder warning comes before the problems', () => {
    const warning = "Run this in the project's main folder: /work/shop.";
    const report = { ...busy() };
    report.collected = { ...report.collected, warnings: [warning] };
    const text = show(report, 'terminal').replace(/\s+/g, ' ');
    expect(text.indexOf(warning)).toBeGreaterThan(-1);
    expect(text.indexOf(warning)).toBeLessThan(text.indexOf('Problems'));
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
    expect(flat(show(data, 'terminal'))).toContain('shop<b>: 6 times, 1 Dec 2026 to 5 Dec 2026');
    const html = show(data, 'html');
    expect(html).toContain('<li>shop&lt;b&gt;: 6 times, 1 Dec 2026 to 5 Dec 2026</li>');
    expect(html).toContain('<li>api: 1 time, date unknown</li>');
    expect(cardOf(html)).not.toContain('shop');
    expect(json(data).findings[0].places[1]).toEqual({
      project: 'api',
      count: 1,
      from: null,
      to: null,
    });
  });

  test('the card never shows unknown use as zero', () => {
    const card = cardOf(show(sample([unsure(rule('Bash(ls)'))]), 'html'));
    expect(card).toContain('used: not enough history');
    expect(card).toContain('>?<');
  });

  test('has one h1, table headers and a title and description', () => {
    const html = show(busy(), 'html');
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html.match(/<th scope="col">/g)).toHaveLength(4);
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    expect(html).toMatch(/<meta name="description" content="[^"]+">/);
  });
});
