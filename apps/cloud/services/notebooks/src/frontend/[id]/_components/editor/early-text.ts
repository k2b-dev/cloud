// The API reads this, too: it imports no page code.
import { extractNotebookDirectiveRanges } from "@k2b/editor/markdown/lib/query-blocks";

/** Lines for a 2160 px viewport plus the 1000 px CodeMirror draws beyond it, at Source mode's 19.6 px a line. */
export const EARLY_VIEW_BUDGET = { lines: Math.ceil((2160 + 1000) / 19.6), characters: 16 * 1024 };
/** A block that begins inside the budget may end up to here. */
const LONGEST_CHARACTERS = 2 * EARLY_VIEW_BUDGET.characters;

/** Where a construct begins that is open at the end of `text`: drawn from a part of it, it would look like something else. */
const openConstruct = (text: string): number | null => {
  const directive = [...text.matchAll(/^ {0,3}:::.*$/gm)].at(-1);
  if (directive && /^ {0,3}:::[ \t]*\S/.test(directive[0])) return directive.index;
  const fence = [...text.matchAll(/^ {0,3}(?:`{3,}|~{3,}).*$/gm)].at(-1);
  if (fence && /(?:mermaid|math)\s*$/.test(fence[0])) return fence.index;
  const math = [...text.matchAll(/^(?:\$\$|\\\[|\\\])/gm)];
  const last = math.at(-1);
  if (last && (last[0] === "\\[" || (last[0] === "$$" && math.filter(([mark]) => mark === "$$").length % 2))) return last.index;
  return null;
};

const TABLE_ROW = /^[ \t]*\|/;

/** The parser looks at every open bracket of a paragraph once for each link in it. More than so many take far too long. */
const MOST_BRACKETS = 2000;
/** What stands before the first paragraph with more open brackets than any text has. */
export const beforeBrackets = (text: string): string => {
  let end = 0;
  for (const paragraph of text.split("\n\n")) {
    if (paragraph.split("[").length > MOST_BRACKETS) return text.slice(0, Math.max(0, end - 2));
    end += paragraph.length + 2;
  }
  return text;
};

/**
 * The first part of a note's text (`editorText`) that the early view draws, bounded however long the note is. Formatted,
 * it ends between two blocks.
 */
export const earlyText = (text: string, mode: "rich" | "source" = "rich"): string => {
  let end = 0;
  for (let line = 0; line < EARLY_VIEW_BUDGET.lines && end <= text.length; line++) {
    const next = text.indexOf("\n", end);
    if ((next < 0 ? text.length : next) > EARLY_VIEW_BUDGET.characters) break;
    end = (next < 0 ? text.length : next) + 1;
  }
  const lines = text.slice(0, Math.max(0, end - 1)).split("\n");
  if (mode === "source") return lines.join("\n");
  // The next empty line ends a paragraph, a list or a table.
  const blank = end > text.length ? -1 : text.indexOf("\n\n", Math.max(0, end - 2));
  const next = blank < 0 ? text.length : blank;
  // A list or a text without one ends at a line; the rows of a table are drawn together or not at all.
  if (next > LONGEST_CHARACTERS && TABLE_ROW.test(text.slice(end, end + 80))) while (TABLE_ROW.test(lines.at(-1) ?? "")) lines.pop();
  let part = beforeBrackets(next > LONGEST_CHARACTERS ? lines.join("\n") : text.slice(0, next));
  if (part === text) return text;
  for (let open = openConstruct(part); open !== null; open = openConstruct(part)) part = part.slice(0, Math.max(0, open - 1));
  return part;
};

/** Whether the early view needs the drawing of the note's blocks, which the server renders once for the whole note. */
export const earlyViewNeedsBlocks = (text: string): boolean => extractNotebookDirectiveRanges(earlyText(text)).length > 0;
