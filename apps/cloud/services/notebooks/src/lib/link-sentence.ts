import { toPlainText } from "./note-title";

/** Characters shown around a link, and how many of them stand before the name. */
const LENGTH = 84;
const BEFORE = 30;

/** Stands where the link begins while the line loses its marks. No note holds this character. */
const LINK = "\u0001";
/** A label may hold brackets of its own words; the address ends the link. */
const linkTo = (noteId: string) =>
  new RegExp(`\\[((?:[^\\[\\]]|\\[[^\\]]*\\])*)\\]\\(note://${noteId}[^)]*\\)|note://${noteId}(?:#[^\\s)]*)?`);

/**
 * The words around the link to `noteId` in a part of another note's Markdown, cut between words. `null` when the
 * line says nothing but the link.
 */
export const linkSentence = (excerpt: string | null, noteId: string): string | null => {
  const found = excerpt ? linkTo(noteId).exec(excerpt) : null;
  if (!excerpt || !found) return null;
  const line = excerpt.lastIndexOf("\n", found.index) + 1;
  const end = excerpt.indexOf("\n", found.index + found[0].length);
  // Far more than is shown, so markup that begins before the cut is rare.
  const before = excerpt
    .slice(Math.max(line, found.index - 160), found.index)
    // The marks a line starts with: a quote, a list item with its box, a heading.
    .replace(/^\s*(?:>\s*)*(?:(?:[-+*]|\d{1,9}[.)])\s+)?(?:\[[ xX]\]\s+)?(?:#{1,6}\s+)?/, "");
  const after = excerpt.slice(found.index + found[0].length, end < 0 ? undefined : end);
  // The line loses its marks as a whole, so the spaces around the link and marks on both sides of it stay as they belong.
  // A table's cell is the sentence of its row.
  const marked = toPlainText(`${before.replace(/\|/g, " ")}${LINK}${found[1] ?? ""}${LINK}${after.replace(/\|/g, " ")}`);
  const parts = marked.split(LINK);
  // A link inside a tag goes with it.
  const [head, label, tail] = parts.length === 3 ? (parts as [string, string, string]) : ["", "", marked];
  if (!/[\p{L}\p{N}]/u.test(head + tail)) return null;
  const text = `${head}${label}${tail}`.replace(/\s+/g, " ").trim();
  let from = Math.max(0, head.length - BEFORE);
  if (from > 0) from = text.indexOf(" ", from) + 1;
  let to = Math.min(text.length, from + LENGTH);
  if (to < text.length) to = Math.max(from + 1, text.lastIndexOf(" ", to));
  return `${from > 0 ? "… " : ""}${text.slice(from, to)}${to < text.length ? " …" : ""}`;
};
