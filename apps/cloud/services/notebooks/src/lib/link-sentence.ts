import { normalizeNoteTitle } from "./note-title";

/** Characters shown around a link, and how many of them stand before the name. */
const LENGTH = 84;
const BEFORE = 30;

const plain = (markdown: string) => normalizeNoteTitle(markdown, "");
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
  // A table's cell is the sentence of its row.
  const cell = (text: string) => text.replace(/\|/g, " ");
  // Far more than is shown, so markup that begins before the cut is rare.
  const before = plain(
    // The marks a line starts with: a quote, a list item with its box, a heading.
    cell(excerpt.slice(Math.max(line, found.index - 160), found.index)).replace(
      /^\s*(?:>\s*)*(?:(?:[-+*]|\d{1,9}[.)])\s+)?(?:\[[ xX]\]\s+)?(?:#{1,6}\s+)?/,
      "",
    ),
  );
  const label = plain(found[1] ?? "");
  const after = plain(cell(excerpt.slice(found.index + found[0].length, end < 0 ? undefined : end)).replace(/^\s+(?=[-+*>]\s)/, ""));
  if (!before && !/[\p{L}\p{N}]/u.test(after)) return null;
  const gap = /^[\p{L}\p{N}(]/u.test(after) ? " " : "";
  const text = `${before ? `${before} ` : ""}${label}${gap}${after}`.replace(/\s+/g, " ").trim();
  let from = Math.max(0, before.length - BEFORE);
  if (from > 0) from = text.indexOf(" ", from) + 1;
  let to = Math.min(text.length, from + LENGTH);
  if (to < text.length) to = Math.max(from + 1, text.lastIndexOf(" ", to));
  return `${from > 0 ? "… " : ""}${text.slice(from, to)}${to < text.length ? " …" : ""}`;
};
