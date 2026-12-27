import type { Assessment, Collected, Format, Matched } from '../types.js';
import { renderHtml } from './html.js';
import { renderJson } from './json.js';
import { buildView } from './model.js';
import { renderTerminal } from './terminal.js';

export type { JsonReport } from './json.js';

export function render(
  collected: Collected,
  matched: Matched,
  assessment: Assessment,
  format: Format,
): string {
  const view = buildView(collected, matched, assessment);
  switch (format) {
    case 'terminal':
      return renderTerminal(view);
    case 'html':
      return renderHtml(view);
    case 'json':
      return renderJson(view);
  }
}
