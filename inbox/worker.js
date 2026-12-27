// The inbox for summaries that people choose to send. Runs on Cloudflare Workers with a D1 database.
// It stores the text and the time it arrived. It never stores or logs an address or any header.
// Nobody can read results through this address: only the owner of the Cloudflare account can.

const MAX_BYTES = 8000;
const MAX_PER_DAY = 500;

const HEAD = [
  /^overgranted \d{1,3}\.\d{1,3}\.\d{1,3} feedback$/,
  /^System: (?:Windows|macOS|Linux|Other), Node\.js \d{1,3}$/,
  /^Grade: (?:\?|[A-F], \d{1,3} out of 100)$/,
  /^Allow rules: \d{1,6}(?: \(\d{1,6} used, \d{1,6} not used, \d{1,6} could not tell\))?$/,
  /^Ask rules: \d{1,6}$/,
  /^Deny rules: \d{1,6}$/,
  /^MCP servers: \d{1,6}(?: \(\d{1,6} used\))?$/,
  /^History: [\d,]{1,12} days?, [\d,]{1,12} files?, [\d,]{1,12} actions?(?:, some could not be read)?$/,
  /^Warnings: \d{1,6}$/,
  /^Problems: \d{1,6}$/,
];
const PROBLEM = /^- (?:high|medium|low), \d{1,4} points: [A-Za-z0-9 ,.()/-]{1,120}$/;

/** Accepts only the exact shape that the tool makes, so no other text can be stored. */
export function isSummary(text) {
  const lines = text.split('\n');
  return (
    lines.length <= HEAD.length + 60 &&
    HEAD.every((pattern, index) => pattern.test(lines[index] ?? '')) &&
    lines.slice(HEAD.length).every((line) => PROBLEM.test(line))
  );
}

/** Reads at most MAX_BYTES, whatever the sender claims about the length. */
async function readText(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) return undefined;
    chunks.push(chunk);
  }
  return new Blob(chunks).text();
}

const reply = (status, text) => new Response(`${text}\n`, { status });

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/v1/results') return reply(404, 'Not found');
    if (request.method !== 'POST') return reply(405, 'Only the overgranted tool uses this address');
    const text = await readText(request);
    if (text === undefined) return reply(413, 'Too long');
    if (!isSummary(text)) return reply(400, 'Not an overgranted summary');
    try {
      // One statement, so the daily limit also holds when many arrive together.
      const { meta } = await env.DB.prepare(
        `INSERT INTO results (summary) SELECT ?1
         WHERE (SELECT count(*) FROM results WHERE received_at > datetime('now', '-1 day')) < ?2`,
      )
        .bind(text, MAX_PER_DAY)
        .run();
      return meta.changes === 1 ? reply(201, 'Saved') : reply(429, 'Full for today');
    } catch {
      return reply(503, 'Try again later');
    }
  },
};
