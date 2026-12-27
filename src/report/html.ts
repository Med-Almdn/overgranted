import { createHash } from 'node:crypto';
import { renderCard } from './card.js';
import {
  certaintySentence,
  fixText,
  historySentence,
  placeText,
  plural,
  SERVER_NOTE,
  serverText,
  skippedSentence,
  type UseStatus,
  usageSentence,
  useText,
  type View,
  type ViewFinding,
  type ViewRule,
} from './model.js';
import { SCRIPT, STYLE } from './page-assets.js';

const MAX_RULES = 5;

const SCOPES = {
  user: 'All your projects',
  project: 'Shared with the project',
  local: 'You, in one project',
  managed: 'Your organization',
};

const STATUS_ORDER: Record<UseStatus, number> = {
  'not-used': 0,
  'could-not-tell': 1,
  used: 2,
  'no-history': 3,
};

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const e = escapeHtml;
const hash = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const code = (text: string) => `<code>${e(text)}</code>`;

function renderFinding(finding: ViewFinding): string {
  const shown = finding.rules.slice(0, MAX_RULES);
  const more = finding.rules.length - shown.length;
  const rules = shown.length
    ? `<ul class="rules">${shown.map((rule) => `<li>${code(rule.text)}</li>`).join('')}${
        more > 0 ? `<li>and ${more} more, listed under Permissions</li>` : ''
      }</ul>`
    : '';
  const places = finding.places.length
    ? `<ul class="rules">${finding.places
        .map((place) => `<li>${e(place.project)}: ${e(placeText(place))}</li>`)
        .join('')}</ul>`
    : '';
  const fix = fixText(finding);
  return `<li class="finding">
<p class="meta"><span class="severity ${finding.severity}">${finding.severity} risk</span> <span>${
    finding.points > 0 ? `${plural(finding.points, 'point')} lost` : 'No points lost'
  }</span></p>
<h3>${e(finding.title)}</h3>
<p>${e(finding.reason)}</p>
${rules}${places}${fix ? `<p><strong>Suggested fix:</strong> ${e(fix)}</p>` : ''}
</li>`;
}

function renderRules(view: View): string {
  const allow = view.rules
    .filter((rule) => rule.decision === 'allow')
    .sort(
      (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (b.count ?? 0) - (a.count ?? 0),
    );
  const others = [
    view.counts.ask ? plural(view.counts.ask, 'rule that asks', 'rules that ask') : '',
    view.counts.deny ? plural(view.counts.deny, 'rule that denies', 'rules that deny') : '',
  ].filter(Boolean);
  const also = others.length
    ? `<p>Not listed, because they limit access: ${others.join(' and ')}.</p>`
    : '';
  if (allow.length === 0) return `<p>No allow rules were found.</p>${also}`;
  const row = (rule: ViewRule) =>
    `<tr><td>${code(rule.text)}<span class="where">${SCOPES[rule.scope]}: ${e(rule.file)}</span></td><td>${e(useText(rule, view))}</td></tr>`;
  return `<p>Claude can do these things without asking you.</p>
<table><thead><tr><th scope="col">Rule</th><th scope="col">Use</th></tr></thead>
<tbody>${allow.map(row).join('\n')}</tbody></table>${also}`;
}

function renderServers(view: View): string {
  if (view.servers.length === 0) return '<p>No MCP servers are configured.</p>';
  const rows = view.servers.map(
    (server) =>
      `<tr><td>${code(server.name)}<span class="where">Set in ${server.files.map(e).join(', ')}</span></td><td>${e(serverText(server, view))}</td></tr>`,
  );
  return `<p>These servers give Claude extra tools. ${e(SERVER_NOTE)}</p>
<table><thead><tr><th scope="col">Server</th><th scope="col">Use</th></tr></thead>
<tbody>${rows.join('\n')}</tbody></table>`;
}

export function renderHtml(view: View): string {
  const csp = [
    "default-src 'none'",
    `script-src ${hash(SCRIPT)}`,
    `style-src ${hash(STYLE)}`,
    'img-src blob: data:',
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const skipped = skippedSentence(view);
  const certainty = certaintySentence(view);
  const next =
    view.fixable > 0
      ? `<section aria-labelledby="next"><h2 id="next">Next step</h2>
<p>${plural(view.fixable, 'rule')} can be fixed for you. Run this command to see each change first. It asks before changing anything and keeps a backup.</p>
<pre tabindex="0"><code>npx overgranted fix</code></pre></section>`
      : '';
  const warnings = view.warnings.length
    ? `<section aria-labelledby="warnings"><h2 id="warnings">Warnings</h2>
<ul>${view.warnings.map((warning) => `<li>${e(warning)}</li>`).join('')}</ul></section>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="generator" content="overgranted">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>Grade ${view.grade}: Claude Code permission report | overgranted</title>
<meta name="description" content="What Claude Code is allowed to do on this computer, what it used, and what to lock down.">
<link rel="icon" href="data:,">
<style>${STYLE}</style>
</head>
<body>
<main>
<figure>
${renderCard(view)}
<figcaption>
<button id="save" type="button" hidden>Save card as image</button>
<span id="save-status" role="status"></span>
<span>The card is safe to share: it has only the grade, score and counts. The rest of this page shows your rules and file paths.</span>
</figcaption>
</figure>

<h1>Grade ${view.grade}: ${view.verdict.toLowerCase()}</h1>
<p class="lead">${view.score} out of 100. ${e(usageSentence(view))}</p>${certainty ? `\n<p>${e(certainty)}</p>` : ''}

<section aria-labelledby="problems"><h2 id="problems">Problems</h2>
${
  view.findings.length
    ? `<p>The most serious come first. The score starts at 100, and each problem takes points away.</p>
<ol class="findings">${view.findings.map(renderFinding).join('\n')}</ol>`
    : '<p>No problems found.</p>'
}</section>
${next}
<section aria-labelledby="permissions"><h2 id="permissions">Permissions</h2>
${renderRules(view)}</section>
<section aria-labelledby="servers"><h2 id="servers">MCP servers</h2>
${renderServers(view)}</section>
<section aria-labelledby="history"><h2 id="history">History checked</h2>
<p>${e(historySentence(view))}</p>${skipped ? `<p>${e(skipped)}</p>` : ''}</section>
${warnings}
<section aria-labelledby="limits"><h2 id="limits">What this report cannot see</h2>
<ul>${view.limits.map((limit) => `<li>${e(limit)}</li>`).join('')}</ul></section>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
