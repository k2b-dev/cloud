import { highlight } from "@k2b/stdlib";
import type { NoteAbove, NoteLook } from "./note-appearance";
import { parseNoteIcon } from "./note-appearance";

const escape = highlight.escape;

const fontSign = (name: string): string => `<i class="ti ti-${escape(name)}" aria-hidden="true"></i>`;

/** A symbol as the page draws it (`NoteSymbolGlyph`, look/NoteLook.tsx). */
const glyph = (icon: string | null, sign = fontSign, fallback = ""): string => {
  const symbol = parseNoteIcon(icon);
  if (!symbol) return fallback;
  return symbol.kind === "emoji" ? `<span class="nb-emoji">${escape(symbol.emoji)}</span>` : sign(symbol.name);
};

/**
 * What stands above a note's title where nobody changes it: Book, a version, the printed note and the PDF. The same
 * elements as `NoteLookHead` draws for the note's page (note-look.port.css), without its buttons. Empty for a note
 * without a symbol, a cover and a note above. `image` draws the picture of a cover; the PDF puts its own there.
 */
export const noteLookHtml = (
  look: NoteLook,
  options: {
    image: (attachmentId: string) => string;
    /** Draws a sign; without it, the page's icon font does. */
    sign?: (name: string) => string;
    /** The note above, where the page may lead to it. */
    above?: (NoteAbove & { href: string; label: string }) | null;
  },
): string => {
  const { cover } = look;
  const { above } = options;
  const symbol = parseNoteIcon(look.icon);
  if (!symbol && !cover && !above) return "";
  const aboveHtml = above
    ? `<a class="nb-above" href="${escape(above.href)}" aria-label="${escape(above.label)}">${glyph(above.icon, fontSign, '<i class="ti ti-file-text" aria-hidden="true"></i>')}<span>${escape(above.title)}</span></a>`
    : "";
  const coverHtml = cover
    ? `<div class="nb-cover-wrap"><div class="nb-cover" data-kind="${escape(cover.kind)}"${
        cover.kind === "image" ? "" : ` data-value="${escape(cover.value)}"`
      }>${cover.kind === "image" ? options.image(cover.value) : ""}</div></div>`
    : "";
  const symbolHtml = symbol
    ? `<div class="nb-look-col"><span class="nb-pageicon" data-kind="${symbol.kind}" aria-hidden="true">${glyph(look.icon, options.sign)}</span></div>`
    : "";
  const attributes = `${cover ? ' data-cover=""' : ""}${symbol ? ' data-symbol=""' : ""}${above ? ' data-above=""' : ""}`;
  return `<div class="nb-look" data-book=""${attributes}>${aboveHtml}${coverHtml}${symbolHtml}</div>`;
};

/** The picture of a cover as a page of Cloud shows it. */
export const coverImageHtml =
  (notebookShortId: string) =>
  (attachmentId: string): string =>
    `<img class="nb-cover-img" alt="" src="/api/notebooks/${encodeURIComponent(notebookShortId)}/attachments/${encodeURIComponent(attachmentId)}/content?v=1">`;
