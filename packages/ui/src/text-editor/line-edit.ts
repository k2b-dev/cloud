import type { ChangeSet, Line, Text } from "@codemirror/state";

/** Everything before a line's own words that decides which Markdown block it belongs to. */
const blockPrefix = /^[ \t]*(?:(?:(?:[-+*]|\d{1,9}[.)])[ \t]+|#{1,6}[ \t]+|>[ \t]?)[ \t]*)*(?:\[[ xX]\][ \t]+)?/;
/**
 * What can make, end or name a block at the place where the words of a line start: a rule, an underline, the second line
 * of a table or an empty item; an empty numbered item or heading; a fence; a directive; an HTML tag, but no address in
 * angle brackets; an anchor; the target of a link beside a pipe. Markdown knows no others, so every other line is words,
 * whatever it starts with.
 */
const blockSyntax = /^(?:[\s|:=*_+.-]*$|(?:\d{1,9}[.)]|#{1,6})(?:\s|$)|```|~~~|:::|<(?![\s\d]|[\w.+-]*[:@])|@[\w-]+\s*$|\[[^\]]*\]:.*\|)/;
const row = /^ {0,3}\|/;
/** The second line of a table, or a row that holds nothing yet. */
const delimiter = /^[\s>|:-]*$/;
/** The prefix of a quote or a list: a table in one is never a table of the note. */
const nested = /^ {0,3}[>*+-]/;
const pipe = /^(?:\\.|[^\\|])*\|/;
/** What can end an HTML block, whose lines are literal. */
const htmlEnds = /(?:--|\?|]]|<\/\w+)?>/g;

const ROW = "row";
/**
 * What decides about blocks in a line of words, `ROW` for a row of a table, or `null` for a line that is block syntax
 * itself. A line with a pipe above the second line of a table is its header.
 */
const startOf = (text: string, next = ""): string | null => {
  if (row.test(text)) return delimiter.test(text) ? null : ROW;
  const prefix = blockPrefix.exec(text)![0];
  const rest = text.slice(prefix.length);
  if (blockSyntax.test(rest)) return null;
  const pipes = pipe.test(rest);
  if (pipes && !nested.test(prefix) && (rest[0] === "|" || (next.trim() && delimiter.test(next)))) return null;
  // A list ends before a line that starts with one of these two, also without a heading or a tag.
  return prefix + /^[#<]?/.exec(rest)![0] + (pipes ? "|" : "");
};

const textOf = (doc: Text, line: number) => (line > 0 && line <= doc.lines ? doc.line(line).text : "");

/**
 * Whether words on this line are a paragraph that touches no block: a plain paragraph or the start of the note above, an
 * empty line below, and nothing indented after it, which could belong to a list item above. An anchor does not count as
 * a plain paragraph, because it names the next line that is not empty.
 */
const standsAlone = (doc: Text, { number }: Line): boolean => {
  const at = (line: number) => textOf(doc, line);
  if (at(number + 1)) return false;
  let below = number + 2;
  while (below <= doc.lines && !at(below)) below++;
  let above = number - 1;
  while (above > 0 && !at(above)) above--;
  while (startOf(at(above)) === "") above--;
  return !at(above) && !/^\s/.test(at(below));
};

export type LineEdit = {
  /** `row` for a line that starts with a pipe, `text` for any other. */
  kind: "text" | "row";
  /** The edited line, as it is now. */
  line: Line;
  /** How far everything behind the edit moved. */
  delta: number;
};

/**
 * A change that only edits words inside one line, or `null`. Typing is almost always one: no line comes or goes, and
 * what decides in the line about Markdown blocks and directives stays as it was. So every block that does not contain
 * the line stays what it was and only moves, and nobody has to read the text again to know that. The first words of a
 * new paragraph count too, when it touches no block. For block syntax itself the answer is `null`; the caller then reads
 * the whole text.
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
  const next = textOf(after, line.number + 1);
  const start = startOf(line.text || old.text, next);
  if (start === null) return null;
  if (!old.text !== !line.text ? start || !standsAlone(after, line) : startOf(old.text, next) !== start) return null;
  if (String(old.text.match(htmlEnds)) !== String(line.text.match(htmlEnds))) return null;
  return { kind: start === ROW ? "row" : "text", line, delta: after.length - before.length };
};
