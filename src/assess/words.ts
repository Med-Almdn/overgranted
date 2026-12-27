/** Finds where a shell word ends, so a hidden value never leaves a piece behind. */

/** For each position: the quote it sits inside, or an empty string. */
export function quoteStates(text: string): string[] {
  const states = new Array<string>(text.length + 1);
  let quote = '';
  for (let i = 0; i <= text.length; i++) {
    states[i] = quote;
    const char = text[i];
    if (char === '\\' && quote !== "'") states[++i] = quote;
    else if (quote ? char === quote : char === '"' || char === "'") quote = quote ? '' : `${char}`;
  }
  return states;
}

const ESCAPED_QUOTE = /\\{1,3}["']/y;

/** Position after the closing quote, or -1. */
function closeQuote(text: string, from: number, quote: string, escapes: boolean): number {
  for (let i = from; i < text.length; i++) {
    if (escapes && text[i] === '\\') i++;
    else if (text[i] === quote) return i + 1;
  }
  return -1;
}

/** Position after the matching bracket. Gives up after a while, so nesting stays cheap. */
function closeBracket(text: string, from: number): number {
  const limit = Math.min(text.length, from + 1000);
  let depth = 1;
  for (let i = from; i < limit; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i + 1;
  }
  return limit;
}

/** Skips quoted text inside a quoted string, such as {\"token\":\"x\"}. */
function escapedEnd(text: string, from: number, quote: string): number {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '\n' || text[i] === '\r') return i;
    if (text[i] === '\\' && text.startsWith(quote, i)) return i + quote.length;
  }
  return text.length;
}

export function wordEnd(text: string, start: number, outer: string): number {
  ESCAPED_QUOTE.lastIndex = start;
  const escaped = ESCAPED_QUOTE.exec(text)?.[0];
  if (escaped) return escapedEnd(text, start + escaped.length, escaped);
  let inside = outer;
  let i = start;
  while (i < text.length) {
    const char = text[i] as string;
    const next = text[i + 1] ?? '';
    if (/\s/.test(char)) break;
    // The next field of an object or list, such as {"password":"x","a":1}.
    if (i > start && /["'`]/.test(text[i - 1] ?? '') && /[,}\]]/.test(char)) {
      if (/^(?:$|[\s"'}\]),\\])/.test(next)) break;
    }
    if (char === '\\' && inside !== "'") {
      if (next === '' || /[\r\n]/.test(next) || (inside && next === inside)) break;
      i += 2;
    } else if (char === inside) {
      if (i === start) {
        // The quote before this one may have been misread, so try it as an opening quote.
        if (next === '' || /[\s)\]},;:]/.test(next)) break;
        const end = closeQuote(text, i + 1, char, char === '"');
        i = end < 0 ? text.length : end;
      } else {
        if (!/[\w"'$\\]/.test(next)) break;
        i++;
      }
      inside = '';
    } else if (char === '$' && (next === "'" || next === '"') && next !== inside) {
      const end = closeQuote(text, i + 2, next, true);
      i = end < 0 ? text.length : end;
    } else if (char === '$' && next === '(') {
      i = closeBracket(text, i + 2);
    } else if (char === '"' || char === "'" || char === '`') {
      if (inside) {
        // Only a quote that also ends inside the outer one is a real pair.
        let end = i + 1;
        while (end < text.length && text[end] !== char && text[end] !== inside) end++;
        i = text[end] === char ? end + 1 : i + 1;
      } else {
        const end = closeQuote(text, i + 1, char, char !== "'");
        i = end < 0 ? text.length : end;
      }
    } else if (char === '&' || (!inside && /[;|]/.test(char))) {
      break;
    } else if (char === ';' && /^(?:\s|$)/.test(next)) {
      break;
    } else if (
      char === ')' &&
      !(inside ? next && next !== inside && !/\s/.test(next) : /\w/.test(next))
    ) {
      break;
    } else i++;
  }
  return i;
}

/** The words of one command from a position up to the next separator. */
export function wordsFrom(text: string, start: number, outer: string): [number, number][] {
  const words: [number, number][] = [];
  let i = start;
  while (i < text.length && words.length < 200) {
    while (text[i] === ' ' || text[i] === '\t') i++;
    const end = wordEnd(text, i, outer);
    if (end === i) break;
    words.push([i, end]);
    i = end;
  }
  return words;
}
