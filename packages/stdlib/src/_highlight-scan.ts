// How the Markdown highlighter finds inline code and labels. Both would need a lookbehind, which stops every script that
// holds one in Safari before 16.4, so the signs before a place are looked at here.

/** Draws each inline code span. A row of backticks without its end is matched alone, so no match starts inside a row. */
export const replaceCodeSpans = (text: string, draw: (ticks: string, content: string) => string): string =>
  text.replace(/(`+)(?:([^\n]+?)\1(?!`))?/g, (match, ticks: string, content?: string) =>
    content === undefined ? match : draw(ticks, content),
  );

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Finds the longest of the labels at a place where no word goes on after it. */
export const labelPattern = (labels: ReadonlySet<string>): RegExp | null => {
  if (labels.size === 0) return null;
  const sorted = [...labels].sort((a, b) => b.length - a.length).map(escapeRegex);
  return new RegExp(`(?:${sorted.join("|")})(?![\\p{L}\\p{N}_])`, "gu");
};

/** Whether a word runs into the place `at`. Only a sign outside of ASCII can take two units. */
const wordBefore = (text: string, at: number): boolean =>
  text.charCodeAt(at - 1) < 128 ? /\w/.test(text.charAt(at - 1)) : /[\p{L}\p{N}_]$/u.test(text.slice(Math.max(0, at - 2), at));

/** Hands `mark` each label that no word runs into. The regex itself knows only what follows a label. */
export const replaceLabels = (text: string, labels: RegExp, mark: (label: string) => string): string => {
  let out = "";
  let done = 0;
  labels.lastIndex = 0;
  for (let match = labels.exec(text); match; match = labels.exec(text)) {
    const [label] = match;
    const inWord = wordBefore(text, match.index);
    if (!inWord) {
      out += text.slice(done, match.index) + mark(label);
      done = match.index + label.length;
    }
    // A label may start inside one that does not count; an empty one must not match at the same place again.
    if (inWord || !label) labels.lastIndex = match.index + (text.codePointAt(match.index)! > 0xffff ? 2 : 1);
  }
  return out + text.slice(done);
};
