/** How surely a rule matches a call. */
export type State = 0 | 1 | 2;
export const NO: State = 0;
export const MAYBE: State = 1;
export const YES: State = 2;

export const weaker = (a: State, b: State): State => (a < b ? a : b);
export const stronger = (a: State, b: State): State => (a > b ? a : b);

/** Matches a whole string where `*` stands for any text. No regular expressions, no backtracking. */
export function wildcardMatch(pattern: string, text: string): boolean {
  if (!pattern.includes('*')) return pattern === text;
  return piecesMatch(pattern.split('*'), text);
}

/** `pieces` is the pattern split on `*`, with at least two entries. */
export function piecesMatch(pieces: string[], text: string): boolean {
  const first = pieces[0] ?? '';
  const last = pieces[pieces.length - 1] ?? '';
  if (text.length < first.length + last.length) return false;
  if (!text.startsWith(first) || !text.endsWith(last)) return false;
  const end = text.length - last.length;
  let pos = first.length;
  for (let i = 1; i < pieces.length - 1; i++) {
    const piece = pieces[i] ?? '';
    const found = text.indexOf(piece, pos);
    if (found < 0 || found + piece.length > end) return false;
    pos = found + piece.length;
  }
  return true;
}
