// The page's CSP allows these two strings by hash, so they must be written out unchanged.

export const STYLE = `
:root {
  color-scheme: light dark;
  --paper: #f8fbf9;
  --ink: #10352b;
  --muted: #3f6256;
  --line: #b4cbc1;
  --tint: #deebe4;
  --fill: #10352b;
  --on-fill: #f8fbf9;
  --head: Bahnschrift, 'DIN Alternate', 'Franklin Gothic Medium', 'Helvetica Neue', Arial, sans-serif;
}
@media screen and (prefers-color-scheme: dark) {
  :root {
    --paper: #0c1c17;
    --ink: #dfeee7;
    --muted: #a3bfb3;
    --line: #35544a;
    --tint: #1a332b;
    --fill: #cfe5da;
    --on-fill: #0c1c17;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100svh;
  background: var(--paper);
  color: var(--ink);
  font: 400 1.0625rem/1.55 'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif;
  hanging-punctuation: first;
  -webkit-text-size-adjust: 100%;
}
main {
  max-width: 53rem;
  margin: 0 auto;
  padding: clamp(1rem, 4vw, 3rem) clamp(1rem, 4vw, 2rem) 5rem;
}
figure { margin: 0 0 3rem; }
#card { display: block; width: 100%; height: auto; }
figcaption {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .5rem 1rem;
  margin-top: 1rem;
  color: var(--muted);
  font-size: .9375rem;
}
figcaption > span:last-child { flex: 1 1 18rem; }
#save-status:empty { display: none; }
button {
  padding: .65rem 1.1rem;
  border: 0;
  border-radius: 2px;
  background: var(--fill);
  color: var(--on-fill);
  font: 600 1rem/1.2 var(--head);
  white-space: nowrap;
  cursor: pointer;
}
button:hover { text-decoration: underline; text-underline-offset: .2em; }
:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }
h1, h2, h3 { font-family: var(--head); font-weight: 700; line-height: 1.2; text-wrap: balance; }
h1 { margin: 0 0 .5rem; font-size: clamp(1.75rem, 1.3rem + 2vw, 2.5rem); }
h2 { margin: 0 0 .5rem; font-size: 1.5rem; }
h3 { margin: .15rem 0 .25rem; font-size: 1.1875rem; overflow-wrap: anywhere; }
section { margin-top: 3.25rem; }
p, li { max-width: 42rem; overflow-wrap: anywhere; }
p { margin: 0 0 .75rem; }
ul { margin: 0; padding-left: 1.2rem; }
.lead { font-size: 1.1875rem; }
code {
  font: 400 .9375em/1.5 'Cascadia Mono', ui-monospace, SFMono-Regular, Consolas, 'DejaVu Sans Mono', monospace;
  font-feature-settings: 'zero';
  font-variant-numeric: slashed-zero;
  overflow-wrap: anywhere;
}
li code, td code {
  margin-inline: -.35em;
  padding: .1em .35em;
  background: var(--tint);
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
pre {
  margin: 0;
  padding: .8rem 1rem;
  background: var(--tint);
  overflow-x: auto;
}
.findings, .rules { padding: 0; list-style: none; }
.finding { max-width: none; padding: 1.4rem 0; border-top: 1px solid var(--line); }
.finding:first-child { margin-top: 1.25rem; }
.finding:last-child { padding-bottom: 0; }
.finding > :last-child { margin-bottom: 0; }
.rules { margin: 0 0 .75rem; }
.rules li { margin: .3rem 0; }
.meta { display: flex; flex-wrap: wrap; gap: .25rem .9rem; align-items: baseline; margin: 0 0 .4rem; color: var(--muted); font-size: .9375rem; }
.severity { color: var(--ink); font-weight: 700; }
.severity::first-letter { text-transform: uppercase; }
.severity { display: inline-block; }
.severity.high { padding: .05rem .5rem; background: var(--fill); color: var(--on-fill); }
.severity.medium { padding: 0 .5rem; box-shadow: inset 0 0 0 2px var(--ink); }
table { width: 100%; margin: 1rem 0; border-collapse: collapse; table-layout: fixed; }
th, td { padding: .7rem 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
th { border-bottom: 2px solid var(--ink); font-family: var(--head); font-weight: 700; }
th:first-child, td:first-child { width: 66%; padding-right: 1.5rem; }
.where { display: block; margin-top: .25rem; color: var(--muted); font-size: .875rem; }
@media print {
  @page { margin: 16mm; }
  body { font-size: 10.5pt; }
  main { max-width: none; padding: 0; }
  figcaption { display: none; }
  figure { margin-bottom: 1.5rem; }
  #card, .severity, code { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  li code, td code { margin-inline: 0; }
  section { margin-top: 1.75rem; }
  h2, h3, .meta { break-after: avoid; }
  tr, .finding { break-inside: avoid; }
}
`;

export const SCRIPT = `
(() => {
  const button = document.getElementById('save');
  const status = document.getElementById('save-status');
  const fail = () => { status.textContent = 'The image could not be made. Take a screenshot instead.'; };
  button.hidden = false;
  button.addEventListener('click', () => {
    const xml = new XMLSerializer().serializeToString(document.getElementById('card'));
    const source = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' }));
    const image = new Image();
    image.onerror = () => { URL.revokeObjectURL(source); fail(); };
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 630;
      canvas.getContext('2d').drawImage(image, 0, 0, 1200, 630);
      URL.revokeObjectURL(source);
      canvas.toBlob((png) => {
        if (!png) return fail();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(png);
        link.download = 'overgranted-card.png';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        status.textContent = 'Saved as overgranted-card.png';
      }, 'image/png');
    };
    image.src = source;
  });
})();
`;
