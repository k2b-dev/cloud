import { HIDDEN, inlinePieces, lineOfLink } from "@k2b/editor/markdown/inline-references";
import { firstLinkInEditor } from "./drawn-parts";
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

/** Every other link stands with its name, as the text shows it, also with brackets in it. */
const withNames = (text: string): string => {
  let named = "";
  let at = 0;
  for (const piece of inlinePieces(text)) {
    if (piece.kind !== "link") continue;
    named += text.slice(at, piece.from) + piece.label;
    at = piece.to;
  }
  return named + text.slice(at);
};

/** A row whose cells were read one by one also loses its marks one by one: a backtick in two cells is no code. */
const cellsToPlainText = (row: string): string =>
  row
    .split("|")
    // A cell begins no list, so its number stays.
    .map((cell) => toPlainText(`${CELL}${withNames(cell)}`).slice(CELL.length))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/** The words around the link at `at`; `null` when no link stands there, or nothing beside it. */
const sentenceAt = (excerpt: string, at: number): string | null => {
  const { from: start, line } = lineOfLink(excerpt, at);
  // The address stands apart from its link, as in `[word]: note://…`, so this line has no words around it.
  const link = linkAt(line, at - start);
  if (!link) return null;
  // Far more than is shown, so markup that begins before the cut is rare.
  const before = line
    .slice(Math.max(0, link.from - 160), link.from)
    // The marks a line starts with: a quote, a list item with its box, a heading, a notice without its end.
    .replace(/^\s*(?:>\s*)*(?:(?:[-+*]|\d{1,9}[.)])\s+)?(?:\[[ xX]\]\s+)?(?:#{1,6}\s+)?(?::::\w*\s+)?/, "");
  const after = line.slice(link.to);
  // The line loses its marks as a whole, so the spaces around the link and marks on both sides of it stay as they belong.
  // A table's cell is the sentence of its row.
  const row = `${before}${LINK}${link.label}${LINK}${after}`.replaceAll(HIDDEN, "");
  const marked = link.cells ? cellsToPlainText(row) : toPlainText(withNames(row).replace(/\|/g, " "));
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
  return excerpt && address >= 0 ? sentenceAt(excerpt, address) : null;
};

/** The words around the first link to `noteId` in a whole note that names it more than once, maybe first in an example. */
export const linkSentenceOf = (contentMd: string, noteId: string): string | null => {
  const link = firstLinkInEditor(contentMd.replace(/\r\n?/g, "\n"), noteId);
  return link && sentenceAt(link.text, link.at);
};
