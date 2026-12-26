import type { ChangeSet, Line, Text } from "@codemirror/state";

/** Everything before a line's own words that decides which Markdown block it belongs to. */
const blockPrefix = /^[ \t]*(?:(?:(?:[-+*]|\d{1,9}[.)])[ \t]+|#{1,6}[ \t]+|>[ \t]?)[ \t]*)*(?:\[[ xX]\][ \t]+)?/;
/** Words, also behind inline marks: never a rule, a fence, a directive, an anchor, HTML or an empty list item. */
const words = /^(?:[*_]{1,3}|~~|==|[[("'“”„‚‘«»$!¿¡]|`(?!`)|#(?=\p{L}))*[\p{L}\p{N}\p{So}]/u;
const emptyItem = /^\d{1,9}[.)](?:\s|$)/;
const row = /^ {0,3}\|/;
/** A table's second line, or a row that holds nothing yet. */
const delimiter = /^[\s|:-]*$/;
/** The longest text that ends an HTML block, such as `</textarea>`. */
const HTML_END = 11;

const kindOf = (text: string): { kind: "text" | "row"; prefix: string } | null => {
  if (row.test(text)) return delimiter.test(text) ? null : { kind: "row", prefix: "" };
  const prefix = blockPrefix.exec(text)![0];
  const rest = text.slice(prefix.length);
  return !text.includes("|") && words.test(rest) && !emptyItem.test(rest) ? { kind: "text", prefix } : null;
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
 * does not contain the line stays what it was and only moves, and nobody has to read the text again to know that. In
 * doubt the answer is `null`; the caller then reads the whole text.
 */
export const lineEdit = (changes: ChangeSet, before: Text, after: Text): LineEdit | null => {
  let only: { fromA: number; toA: number; fromB: number; toB: number } | undefined;
  let several = false;
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    several ||= only !== undefined;
    only = { fromA, toA, fromB, toB };
  });
  if (!only || several) return null;
  const old = before.lineAt(only.fromA);
  const line = after.lineAt(only.fromB);
  if (only.toA > old.to || only.toB > line.to) return null;
  const was = kindOf(old.text);
  const is = was && kindOf(line.text);
  if (!is || is.kind !== was.kind || is.prefix !== was.prefix) return null;
  const touchesHtml = (text: string, from: number, to: number) => /[<>]/.test(text.slice(Math.max(0, from - HTML_END), to + HTML_END));
  if (touchesHtml(old.text, only.fromA - old.from, only.toA - old.from)) return null;
  if (touchesHtml(line.text, only.fromB - line.from, only.toB - line.from)) return null;
  return { kind: is.kind, line, delta: after.length - before.length };
};
