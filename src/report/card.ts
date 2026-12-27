import type { Grade } from '../types.js';
import type { View } from './model.js';

const INK = '#10352b';
const MUTED = '#3f6256';
const LINE = '#a9c4b8';
const PAPER = '#e8f1ec';
const HEAD =
  "Bahnschrift, 'DIN Alternate', 'Franklin Gothic Medium', 'Helvetica Neue', Arial, sans-serif";
const GRADES: Grade[] = ['A', 'B', 'C', 'D', 'F'];

/** Fine-line seal like the ones printed on certificates. */
function seal(cx: number, cy: number): string {
  const steps = 720;
  let path = '';
  for (let strand = 0; strand < 4; strand++) {
    for (let i = 0; i < steps; i++) {
      const angle = (i / steps) * Math.PI * 2;
      const r = 184 + 17 * Math.sin(angle * 30 + (strand * Math.PI) / 2);
      const x = (cx + r * Math.cos(angle)).toFixed(1);
      const y = (cy + r * Math.sin(angle)).toFixed(1);
      path += `${i === 0 ? 'M' : 'L'}${x} ${y}`;
    }
    path += 'Z';
  }
  return `<path d="${path}" fill="none" stroke="${LINE}" stroke-width="1.5"/>`;
}

/**
 * The part people share. It gets only the grade and numbers, so no path,
 * name, rule or command can end up in it.
 */
export function renderCard(view: View): string {
  const { grade, score, counts, history } = view;
  // Unknown use must not look like a certain number.
  const unknown = (counts.couldNotTell ?? 0) > 0;
  const usedCount =
    counts.used === null || (unknown && counts.used === 0)
      ? '?'
      : `${counts.used}${unknown ? '+' : ''}`;
  const usedLabel = !history.available
    ? 'used: no history found'
    : history.days
      ? `used in the last ${history.days === 1 ? 'day' : `${history.days} days`}`
      : 'used in the history found';
  const rows: [string, string][] = [
    [String(counts.allow), counts.allow === 1 ? 'permission allowed' : 'permissions allowed'],
    [usedCount, unknown && counts.used === 0 ? 'used: not enough history' : usedLabel],
    [String(view.findings.length), view.findings.length === 1 ? 'problem found' : 'problems found'],
  ];
  const left = 560;
  const right = 1136;
  const rowSvg = rows
    .map(([value, label], index) => {
      const y = 226 + index * 104;
      const line =
        index === 0
          ? ''
          : `<path d="M${left} ${y - 70}H${right}" stroke="${LINE}" stroke-width="2"/>`;
      return `${line}<text x="${left}" y="${y}" font-size="68" font-weight="700" fill="${INK}">${value}</text><text x="${left + 170}" y="${y}" font-size="35" fill="${INK}">${label}</text>`;
    })
    .join('');
  const cell = 105;
  const scale = GRADES.map((letter, index) => {
    const x = left + index * (cell + 12);
    const current = letter === grade;
    return `<rect x="${x + 1.5}" y="501.5" width="${cell}" height="62" fill="${current ? INK : 'none'}" stroke="${current ? INK : LINE}" stroke-width="3"/><text x="${x + 1.5 + cell / 2}" y="546" font-size="38" font-weight="700" text-anchor="middle" fill="${current ? PAPER : MUTED}">${letter}</text>`;
  }).join('');

  return `<svg id="card" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630" role="img" aria-label="overgranted: grade ${grade}, ${score} out of 100" font-family="${HEAD}">
<rect width="1200" height="630" fill="${PAPER}"/>
<rect x="20" y="20" width="1160" height="590" fill="none" stroke="${INK}" stroke-width="4"/>
<text x="64" y="100" font-size="50" font-weight="700" fill="${INK}">overgranted</text>
<text x="${left}" y="98" font-size="35" fill="${MUTED}">Claude Code permissions</text>
${seal(268, 330)}
<text x="268" y="418" font-size="250" font-weight="700" text-anchor="middle" fill="${INK}">${grade}</text>
<text x="268" y="582" font-size="42" font-weight="700" text-anchor="middle" fill="${INK}">${score} out of 100</text>
${rowSvg}
${scale}
</svg>`;
}
