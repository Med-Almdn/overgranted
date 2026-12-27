export interface Command {
  /** Lower-case program name without folder or .exe. */
  program: string;
  args: string[];
  /** Files after `<`. */
  inputs: string[];
}

/** Programs that only start another program. */
const WRAPPERS = new Set(
  'sudo doas env nohup time command exec xargs npx bunx pnpx uvx timeout nice'.split(' '),
);
/** The same, written as two words. */
const TWO_WORD_WRAPPERS = new Set([
  'npm exec',
  'pnpm exec',
  'pnpm dlx',
  'yarn dlx',
  'yarn exec',
  'uv run',
  'poetry run',
  'bundle exec',
]);
const SHELLS = new Set('bash sh zsh dash ksh fish powershell pwsh cmd'.split(' '));

export const isShell = (program: string) => SHELLS.has(program);

/** Position of the last character of the closing line, or -1. */
function heredocEnd(text: string, from: number, name: string): number {
  for (let at = text.indexOf(name, from); at >= 0; at = text.indexOf(name, at + 1)) {
    const end = at + name.length;
    const line = text.lastIndexOf('\n', at) + 1;
    if (line > from && /^[ \t]*$/.test(text.slice(Math.max(line, at - 200), at))) {
      if (end === text.length || /[\r\n)]/.test(text[end] as string)) return end - 1;
    }
  }
  return -1;
}

/** Longer commands are cut, so a huge one cannot slow the report down. */
const MAX_LENGTH = 100_000;
const HEREDOC = /<<-?[ \t]*(["']?)([A-Za-z_]\w*)\1/y;

/** Splits a command line into words per command. Good enough for risk hints, not a full shell. */
function splitWords(text: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word = '';
  let started = false;
  let quote = '';
  const heredocs: string[] = [];
  const unclosed = new Set<string>();
  const endWord = () => {
    if (started) words.push(word);
    word = '';
    started = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quote) {
      if (char === quote) quote = '';
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (char === '\\' && /[\s"']/.test(text[i + 1] ?? '')) {
      i++;
      if (text[i] !== '\n') word += text[i];
      started = true;
    } else if (/[;|&\n()`]/.test(char)) {
      endCommand();
      // The text of a heredoc is data, not commands.
      while (char === '\n' && heredocs.length > 0) {
        const name = heredocs.shift() as string;
        const end = unclosed.has(name) ? -1 : heredocEnd(text, i, name);
        if (end < 0) unclosed.add(name);
        else i = end;
      }
    } else if (/\s/.test(char)) {
      endWord();
    } else if (text.startsWith('<<<', i)) {
      endWord();
      words.push('>');
      i += 2;
    } else if (text.startsWith('<<', i)) {
      endWord();
      HEREDOC.lastIndex = i;
      const start = HEREDOC.exec(text);
      if (start) heredocs.push(start[2] as string);
      i += start ? start[0].length - 1 : 1;
    } else if (char === '<' || char === '>') {
      endWord();
      if (words.at(-1) !== char) words.push(char);
    } else {
      word += char;
      started = true;
    }
  }
  endCommand();
  return commands;
}

function programName(word: string): string {
  const name = word.replaceAll('\\', '/').split('/').at(-1) ?? '';
  return name.toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '');
}

export function parseCommands(text: string, depth = 0): Command[] {
  const result: Command[] = [];
  for (const all of splitWords(text.slice(0, MAX_LENGTH))) {
    const inputs: string[] = [];
    const words: string[] = [];
    for (let i = 0; i < all.length; i++) {
      const word = all[i] as string;
      if (word === '<' || word === '>') {
        const file = all[++i];
        if (word === '<' && file) inputs.push(file);
      } else words.push(word);
    }
    // Look behind wrappers, but keep `sudo *` as it is.
    let at = 0;
    for (;;) {
      while (/^\w+=/.test(words[at] ?? '')) at++;
      const name = programName(words[at] ?? '');
      const skip = WRAPPERS.has(name)
        ? 1
        : TWO_WORD_WRAPPERS.has(`${name} ${words[at + 1]}`)
          ? 2
          : 0;
      if (!skip) break;
      let next = at + skip;
      while (/^(?:-|\w+=|\d+[smh]?$)/.test(words[next] ?? '')) next++;
      const target = words[next];
      if (!target || target.startsWith('*')) break;
      at = next;
    }
    const first = words[at];
    const args = words.slice(at + 1);
    if (first === undefined) {
      if (inputs.length > 0) result.push({ program: '', args: [], inputs });
      continue;
    }
    const program = programName(first);
    result.push({ program, args, inputs });
    const flag = isShell(program) ? args.findIndex((a) => /^(?:-\w*c|-command|\/c)$/i.test(a)) : -1;
    const script = flag >= 0 ? args.slice(flag + 1).join(' ') : '';
    if (script && depth < 3) result.push(...parseCommands(script, depth + 1));
  }
  return result;
}
