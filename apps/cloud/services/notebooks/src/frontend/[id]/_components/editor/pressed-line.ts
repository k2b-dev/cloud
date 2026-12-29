/**
 * Where a place in the first view of a note stands in the note's document, when somebody has changed the note since.
 * This is the only place where the two texts are compared. Nothing is guessed: a line counts only while it stands once
 * in each of them, so letters never go into a line that says something else.
 */
import type { Text } from "@codemirror/state";
import type { EarlyPos } from "./early-input";

/**
 * A line without the blanks that say nothing: how many of them stand between two words, those beside the bars of a table,
 * which lines its columns up anew, and those at the end. A blank that comes or goes between two letters counts, and so does
 * every blank of the indent: "10 0" is not "100", and an entry one step further in belongs to another one.
 */
const said = (line: string) => {
  const from = /[^ \t]|$/.exec(line)!.index;
  const rest = line
    .slice(from)
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\| ?/g, "|")
    .replace(/ $/, "");
  return rest && line.slice(0, from) + rest;
};

const isBlank = (letter: string | undefined) => letter === " " || letter === "\t";
/** The same letter in two lines that differ in blanks only. */
const sameLetter = (before: string, after: string, offset: number) => {
  if (before === after) return offset;
  const letters = before.slice(0, offset).replace(/[ \t]/g, "").length;
  let behind = 0;
  for (let left = letters; left > 0; behind++) if (!isBlank(after[behind])) left--;
  let next = behind;
  while (isBlank(after[next])) next++;
  // Directly before a letter it stays there. At the end of a word or of a cell it stays behind that one.
  const first = before[offset];
  if (first !== undefined && first !== "|" && !isBlank(first)) return next;
  let blanks = 0;
  while (isBlank(before[offset - 1 - blanks])) blanks++;
  return Math.min(behind + blanks, next);
};

/** For each line its number while it stands only once, and `null` for the others. Empty lines are all alike. */
const onceIn = (lines: string[]) => {
  const at = new Map<string, number | null>();
  for (const [index, line] of lines.entries()) at.set(line, line === "" || at.has(line) ? null : index);
  return (line: string | undefined) => (line === undefined ? null : (at.get(line) ?? null));
};

/**
 * `shown` is the number of lines in the first view, which holds only the beginning of a long note. The page knows the
 * whole note, so a line further down that says the same counts, too.
 */
export const followPressed = (before: Text, after: Text, shown: number) => {
  const [old, now] = [[...before.iterLines()], [...after.iterLines()]];
  const [was, is] = [old.map(said), now.map(said)];
  const [oldOnce, nowOnce] = [onceIn(was), onceIn(is)];
  const same = before.eq(after);
  /** The whole note, or its beginning down to the end of the first view, says what it did. */
  const unchanged = (line: number) => {
    if (same || line >= shown || shown >= old.length) return same;
    // Below equal lines at the end of the first view, one from further down may have moved up. The next single one tells.
    const next = was.findIndex((text, index) => index > line && oldOnce(text) !== null);
    if (next < 0) return false;
    for (let index = Math.max(shown - 1, next); index >= 0; index--) if (old[index] !== now[index]) return false;
    return true;
  };
  /**
   * How far the lines from `first` to `last` have moved, or `null` if they do not count. Of selected lines `every` one has
   * to. A drawn block takes no letters itself, so there one is enough to find it, and the others only have to be the same.
   */
  const movedBy = (first: number, last: number, every: boolean) => {
    if (unchanged(last)) return 0;
    let by: number | null = null;
    for (let line = first; line <= last; line++) {
      const at = oldOnce(was[line]) === null ? null : nowOnce(was[line]);
      if (at !== null) by ??= at - line;
      else if (every) return null;
    }
    for (let line = first; by !== null && line <= last; line++) if (was[line] !== is[line + by]) return null;
    return by;
  };
  const lineOf = (pos: number) => before.lineAt(pos).number - 1;
  const placeOf = (pos: number, by: number) => {
    const line = before.lineAt(pos);
    const there = after.line(line.number + by);
    return there.from + sameLetter(line.text, there.text, pos - line.from);
  };
  /** The place in the new text. `gone`: its line does not count, and `near` says where a new paragraph can stand. */
  return ({ pos, cell, apart, block, selected }: EarlyPos, near: number): EarlyPos => {
    const by = movedBy(lineOf(block?.from ?? pos), lineOf(block?.to ?? pos), !block);
    if (by === null) return { pos: near, cell: false, apart: true, gone: true };
    const place: EarlyPos = { pos: placeOf(pos, by), cell, apart };
    if (!selected) return place;
    // The line break behind the last line belongs to whatever stands there by now.
    const end = before.lineAt(selected.to).from === selected.to ? Math.max(selected.from, selected.to - 1) : selected.to;
    if (movedBy(lineOf(selected.from), lineOf(end), true) !== by) return place;
    const to = placeOf(end, by);
    return { ...place, selected: { from: place.pos, to, text: after.sliceString(place.pos, to) } };
  };
};
