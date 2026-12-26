import type { ChangeSet, Line, Text } from "@codemirror/state";

/** Everything before a line's own words that decides which Markdown block it belongs to. */
const blockPrefix = /^[ \t]*(?:(?:(?:[-+*]|\d{1,9}[.)])[ \t]+|#{1,6}[ \t]+|>[ \t]?)[ \t]*)*(?:\[[ xX]\][ \t]+)?/;
/** Words, also behind inline marks, or the slash of a command: never a rule, a fence, a directive, an anchor, HTML or an empty list item. */
const words = /^(?:\/|(?:[*_]{1,3}|~~|==|[[("'“”„‚‘«»$!¿¡]|`(?!`)|#(?=\p{L}))*[\p{L}\p{N}\p{So}])/u;
const emptyItem = /^\d{1,9}[.)](?:\s|$)/;
const row = /^ {0,3}\|/;
/** A table's second line, or a row that holds nothing yet. */
const delimiter = /^[\s|:-]*$/;
/** The longest text that ends an HTML block, such as `</textarea>`. */
const HTML_END = 11;

const ROW = "|";
/** What stands before the words of a line, `ROW` for a row of a table, or `null` in doubt. */
const startOf = (text: string): string | null => {
  if (row.test(text)) return delimiter.test(text) ? null : ROW;
  const prefix = blockPrefix.exec(text)![0];
  const rest = text.slice(prefix.length);
  return !text.includes("|") && words.test(rest) && !emptyItem.test(rest) ? prefix : null;
};

/**
 * Whether words on this line are a paragraph that touches no block: a plain paragraph or the start of the note above, an
 * empty line below, and nothing indented after it, which could belong to a list item above. An anchor does not count as
 * a plain paragraph, because it names the next line that is not empty.
 */
const standsAlone = (doc: Text, { number }: Line): boolean => {
  const at = (line: number) => (line > 0 && line <= doc.lines ? doc.line(line).text : "");
  if (at(number + 1)) return false;
  let below = number + 2;
  while (below <= doc.lines && !at(below)) below++;
  let above = number - 1;
  while (above > 0 && !at(above)) above--;
  while (startOf(at(above)) === "") above--;
  return !at(above) && !/^\s/.test(at(below));
};

export type LineEdit = {
  /** `text` for a line of words, `row` for a line that starts with a pipe. */
  kind: "text" | "row";
  /** The edited line, as it is now. */
  line: Line;
  /** How far everything behind the edit moved. */
  delta: number;
};

/**
 * A change that only edits words inside one line, or `null`. Typing is almost always one: no line comes or goes, and
 * the start of the line, which alone decides about Markdown blocks and directives, stays as it was. So every block that
 * does not contain the line stays what it was and only moves, and nobody has to read the text again to know that. The
 * first words of a new paragraph count too, when it touches no block. In doubt the answer is `null`; the caller then
 * reads the whole text.
 */
export const lineEdit = (changes: ChangeSet, before: Text, after: Text): LineEdit | null => {
  let only: { fromA: number; toA: number; fromB: number; toB: number } | undefined;
  let count = 0;
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    count++;
    only = { fromA, toA, fromB, toB };
  });
  if (!only || count > 1) return null;
  const old = before.lineAt(only.fromA);
  const line = after.lineAt(only.fromB);
  if (only.toA > old.to || only.toB > line.to) return null;
  const start = startOf(line.text || old.text);
  if (start === null) return null;
  if (!old.text !== !line.text ? start || !standsAlone(after, line) : startOf(old.text) !== start) return null;
  const touchesHtml = (text: string, from: number, to: number) => /[<>]/.test(text.slice(Math.max(0, from - HTML_END), to + HTML_END));
  if (touchesHtml(old.text, only.fromA - old.from, only.toA - old.from)) return null;
  if (touchesHtml(line.text, only.fromB - line.from, only.toB - line.from)) return null;
  return { kind: start === ROW ? "row" : "text", line, delta: after.length - before.length };
};
