import { readdir } from 'node:fs/promises';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test, vi } from 'vitest';
import { sendSummary } from '../src/send.js';
import { allow, createWorld } from './quality/world.js';

const closers: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const close of closers.splice(0)) close();
});

function outbox(works = true) {
  const sent: string[] = [];
  const send = async (text: string) => {
    sent.push(text);
    return works;
  };
  return { sent, send };
}

const world = () => createWorld({ user: allow('Bash(rm zebrafolder/*)') });

test.each([[''], ['n'], ['no'], ['maybe'], ['yes please']])(
  'the report sends nothing after the answer "%s"',
  async (answer) => {
    const { sent, send } = outbox();
    const { code, out, questions } = await (await world()).go([], [answer], { send });
    expect(code).toBe(0);
    expect(questions).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(out).toContain('Nothing was sent.');
  },
);

test('the report sends the summary after a yes, and asks only once', async () => {
  const { sent, send } = outbox();
  const place = await world();
  const first = await place.go([], ['y'], { send });
  expect(first.out).toContain('Sent. Thank you!');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatch(/^overgranted \S+ feedback\n/);
  expect(sent[0]).not.toMatch(/zebra|Bash\(/);
  expect((await place.go([], ['y'], { send })).questions).toEqual([]);
  expect(sent).toHaveLength(1);
});

test('what a person sees is exactly what is sent', async () => {
  const { sent, send } = outbox();
  const { out, questions } = await (await world()).go([], ['s', 'yes'], { send });
  expect(questions).toHaveLength(2);
  expect(out.split(/^-{60}$/m)[1]?.trim()).toBe(sent[0]);
});

test('seeing the summary is not a yes', async () => {
  const { sent, send } = outbox();
  await (await world()).go([], ['s', ''], { send });
  expect(sent).toEqual([]);
});

test.each([[['--json']], [['--check']], [['fix']], [['undo']], [['--help']]])(
  '%j never offers to send',
  async (args) => {
    const { sent, send } = outbox();
    const { questions } = await (await world()).go(args, [], { send });
    expect(questions.filter((question) => question.includes('Send'))).toEqual([]);
    expect(sent).toEqual([]);
  },
);

test('without a person or an inbox, nothing is asked, sent or written', async () => {
  const { sent, send } = outbox();
  const place = await world();
  await place.go([], undefined, { send });
  await place.go(['feedback'], undefined, { send });
  expect((await place.go([], ['y'])).questions).toEqual([]);
  expect(sent).toEqual([]);
  expect(await readdir(place.home)).not.toContain('.overgranted');
});

test('the report still works when sending fails', async () => {
  const { send } = outbox(false);
  const { code, out, err } = await (await world()).go([], ['y'], { send });
  expect(code).toBe(0);
  expect(out).not.toContain('Thank you');
  expect(err).toContain('could not be sent');
  expect(err).toContain('VPN');
});

test('feedback asks every time and offers the text to copy when sending fails', async () => {
  const place = await world();
  const good = outbox();
  await place.go(['feedback'], ['y'], { send: good.send });
  await place.go(['feedback'], ['y'], { send: good.send });
  await place.go(['feedback'], [''], { send: good.send });
  expect(good.sent).toHaveLength(2);
  const { code, out } = await place.go(['feedback'], ['y'], { send: outbox(false).send });
  expect(code).toBe(1);
  expect(out).toContain('copy the text');
});

async function serve(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

test('sendSummary posts the text and nothing that names the person', async () => {
  let body = '';
  let headers = {};
  const url = await serve((request, response) => {
    headers = request.headers;
    request.setEncoding('utf8').on('data', (part) => {
      body += part;
    });
    request.on('end', () => response.writeHead(201).end());
  });
  expect(await sendSummary('hello\nGrade: A', url)).toBe(true);
  expect(body).toBe('hello\nGrade: A');
  expect(Object.keys(headers).sort()).toEqual([
    'accept',
    'accept-encoding',
    'accept-language',
    'connection',
    'content-length',
    'content-type',
    'host',
    'sec-fetch-mode',
    'user-agent',
  ]);
});

test('sendSummary reports a refusal, a redirect, silence and no server as not sent', async () => {
  const refuse = await serve((_, response) => response.writeHead(400).end());
  const other = await serve((_, response) => response.writeHead(201).end());
  const redirect = await serve((_, response) => response.writeHead(307, { location: other }).end());
  const silent = await serve(() => {});
  expect(await sendSummary('x', refuse)).toBe(false);
  expect(await sendSummary('x', redirect)).toBe(false);
  expect(await sendSummary('x', silent, 200)).toBe(false);
  expect(await sendSummary('x', 'http://127.0.0.1:1/')).toBe(false);
  expect(await sendSummary('x', '')).toBe(false);
});
