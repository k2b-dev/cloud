import { inlinePieces } from "@k2b/editor/markdown/inline-references";
import { drawnInEditor } from "./drawn-parts";
import { toPlainText } from "./note-title";

/** Characters read before and after a link for its sentence. */
export const SENTENCE_REACH = 400;

/** Characters shown around a link, and how many of them stand before the name. */
const LENGTH = 84;
const BEFORE = 30;

/** Stands where the link begins and ends while the line loses its marks. No note holds this character. */
const LINK = "\u0001";

/** The link of `line` that holds the address at `at`; its line reads as one text, or as the cells of a table. */
const linkAt = (line: string, at: number): { from: number; to: number; label: string } | null => {
  const [left, right] = [line.lastIndexOf("|", at) + 1, line.indexOf("|", at)];
  for (const [from, to] of [
    [0, line.length],
    [left, right < 0 ? line.length : right],
  ] as const)
    for (const piece of inlinePieces(line.slice(from, to)))
      if (piece.kind === "link" && from + piece.from <= at && at < from + piece.to)
        return { from: from + piece.from, to: from + piece.to, label: piece.label };
  return null;
};

/**
 * The words around the link to `noteId` in a part of another note's Markdown, cut between words. `null` when the
 * line says nothing but the link. `near` is the link's place where the part names the note more than once.
 */
export const linkSentence = (excerpt: string | null, noteId: string, near = 0): string | null => {
  const address = excerpt?.indexOf(`note://${noteId}`, near) ?? -1;
  if (!excerpt || address < 0) return null;
  const start = excerpt.lastIndexOf("\n", address) + 1;
  const end = excerpt.indexOf("\n", address);
  const line = excerpt.slice(start, end < 0 ? undefined : end);
  // The address stands apart from its link, as in `[word]: note://…`, so this line has no words around it.
  const link = linkAt(line, address - start);
  if (!link) return null;
  // Far more than is shown, so markup that begins before the cut is rare.
  const before = line
    .slice(Math.max(0, link.from - 160), link.from)
    // The marks a line starts with: a quote, a list item with its box, a heading.
    .replace(/^\s*(?:>\s*)*(?:(?:[-+*]|\d{1,9}[.)])\s+)?(?:\[[ xX]\]\s+)?(?:#{1,6}\s+)?/, "");
  const after = line.slice(link.to);
  // The line loses its marks as a whole, so the spaces around the link and marks on both sides of it stay as they belong.
  // A table's cell is the sentence of its row.
  const marked = toPlainText(`${before.replace(/\|/g, " ")}${LINK}${link.label}${LINK}${after.replace(/\|/g, " ")}`);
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

/** The words around the first link to `noteId` that a whole note draws. */
export const linkSentenceOf = (contentMd: string, noteId: string): string | null => {
  const at = drawnInEditor(contentMd).links.get(noteId);
  return at === undefined ? null : linkSentence(contentMd.replace(/\r\n?/g, "\n"), noteId, at);
};
