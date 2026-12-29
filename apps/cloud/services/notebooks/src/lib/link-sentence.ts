import { inlinePieces, literalBlocks } from "@k2b/editor/markdown/inline-references";
import { notebookExcludedRanges } from "./drawn-parts";
import { toPlainText } from "./note-title";

/** Characters read before and after a link for its sentence. */
export const SENTENCE_REACH = 400;

/** Characters shown around a link, and how many of them stand before the name. */
const LENGTH = 84;
const BEFORE = 30;

/** Stands where the link begins and ends while the line loses its marks. No note holds this character or the next. */
const LINK = "\u0001";
/** Stands where a cell of a table begins. */
const CELL = "\u0002";

/** The link of `line` that holds the address at `at`; its line reads as one text, or as the cells of a table. */
const linkAt = (line: string, at: number): { from: number; to: number; label: string; cells: boolean } | null => {
  const [left, right] = [line.lastIndexOf("|", at) + 1, line.indexOf("|", at)];
  for (const [from, to, cells] of [
    [0, line.length, false],
    [left, right < 0 ? line.length : right, true],
  ] as const)
    for (const piece of inlinePieces(line.slice(from, to)))
      if (piece.kind === "link" && from + piece.from <= at && at < from + piece.to)
        return { from: from + piece.from, to: from + piece.to, label: piece.label, cells };
  return null;
};

/** A row whose cells were read one by one also loses its marks one by one: a backtick in two cells is no code. */
const cellsToPlainText = (row: string): string =>
  row
    .split("|")
    // A cell begins no list, so its number stays.
    .map((cell) => toPlainText(`${CELL}${cell}`).slice(CELL.length))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/** The words around the link whose address stands at `address`; `undefined` when no link stands there. */
const sentenceAt = (excerpt: string, address: number): string | null | undefined => {
  const start = excerpt.lastIndexOf("\n", address) + 1;
  const end = excerpt.indexOf("\n", address);
  const line = excerpt.slice(start, end < 0 ? undefined : end);
  // The address stands apart from its link, as in `[word]: note://…`, so this line has no words around it.
  const link = linkAt(line, address - start);
  if (!link) return undefined;
  // Far more than is shown, so markup that begins before the cut is rare.
  const before = line
    .slice(Math.max(0, link.from - 160), link.from)
    // The marks a line starts with: a quote, a list item with its box, a heading.
    .replace(/^\s*(?:>\s*)*(?:(?:[-+*]|\d{1,9}[.)])\s+)?(?:\[[ xX]\]\s+)?(?:#{1,6}\s+)?/, "");
  const after = line.slice(link.to);
  // The line loses its marks as a whole, so the spaces around the link and marks on both sides of it stay as they belong.
  // A table's cell is the sentence of its row.
  const row = `${before}${LINK}${link.label}${LINK}${after}`;
  const marked = link.cells ? cellsToPlainText(row) : toPlainText(row.replace(/\|/g, " "));
  const parts = marked.split(LINK);
  // A link inside a tag goes with it.
  const [head, name, tail] = parts.length === 3 ? (parts as [string, string, string]) : ["", "", marked];
  if (!/[\p{L}\p{N}]/u.test(head + tail)) return null;
  const text = `${head}${name}${tail}`.replace(/\s+/g, " ").trim();
  let from = Math.max(0, head.length - BEFORE);
  if (from > 0) from = text.indexOf(" ", from) + 1;
  let to = Math.min(text.length, from + LENGTH);
  if (to < text.length) to = Math.max(from + 1, text.lastIndexOf(" ", to));
  return `${from > 0 ? "… " : ""}${text.slice(from, to)}${to < text.length ? " …" : ""}`;
};

/**
 * The words around the link to `noteId` in a part of another note's Markdown, cut between words. `null` when the
 * line says nothing but the link.
 */
export const linkSentence = (excerpt: string | null, noteId: string): string | null => {
  const address = excerpt?.indexOf(`note://${noteId}`) ?? -1;
  return excerpt && address >= 0 ? (sentenceAt(excerpt, address) ?? null) : null;
};

/** The blocks that draw something else in place of their text. */
const DIRECTIVE = /^ {0,3}:::(?:query|toc|data|chart|map)/m;

/** How many places of a note are looked at for the first real link. */
const PLACES = 50;

/**
 * The words around the first link to `noteId` in a whole note that names it more than once, maybe first in an example.
 * A list asks for a hundred notes at once, so this reads their blocks and a few lines, and never draws a note.
 */
export const linkSentenceOf = (contentMd: string, noteId: string): string | null => {
  const text = contentMd.replace(/\r\n?/g, "\n");
  const name = `note://${noteId}`;
  let literal: { from: number; to: number }[] = [];
  /** How far the blocks are read: up to the first place, and to the end only when that one is no link. */
  let end = 0;
  let at = text.indexOf(name);
  for (let place = 0; at >= 0 && place < PLACES; place++, at = text.indexOf(name, at + name.length)) {
    if (at >= end) {
      const line = text.indexOf("\n", at);
      end = end || line < 0 ? text.length : line;
      literal = [...literalBlocks(text, end), ...(DIRECTIVE.test(text) ? notebookExcludedRanges(text) : [])];
    }
    if (literal.some(({ from, to }) => from <= at && at < to)) continue;
    const sentence = sentenceAt(text, at);
    if (sentence !== undefined) return sentence;
  }
  return null;
};
