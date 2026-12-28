import { earlyViewScrolled } from "./early-input";
import { previewReadingPosition, type ReadingPlace } from "./reading-position";

/**
 * Where a note was read stands in its history entry, so Back, Forward and a reload return there. This file holds the
 * rule: a note opens where the person has scrolled its early view, else at the place its entry keeps, else at the
 * heading its address names, else at its top. Each note writes and reads only its own place, also in an entry that
 * another note left to it, as after a Back that failed. An entry without a place is one nobody scrolled in: the top is a
 * place like any other.
 */
const KEY = "notebooks.reading";

const recordOf = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" ? { ...value } : {});
const placesOf = () => recordOf(recordOf(window.history.state)[KEY]);

/** The place this note keeps in the current entry; null while nobody has scrolled it there. */
export const entryPlace = (noteId: string): ReadingPlace | null => {
  const kept = placesOf()[noteId];
  if (kept === "top") return kept;
  const { line, into } = recordOf(kept);
  return typeof line === "number" && Number.isInteger(line) && line > 0 && typeof into === "number" ? { line, into } : null;
};

export const keepEntryPlace = (noteId: string, place: ReadingPlace) => {
  if (JSON.stringify(placesOf()[noteId]) === JSON.stringify(place)) return;
  try {
    window.history.replaceState({ ...recordOf(window.history.state), [KEY]: { ...placesOf(), [noteId]: place } }, "");
  } catch {
    // A browser limits how often a page may write its history. The next scroll keeps the place.
  }
};

const scrollerOf = (preview: HTMLElement) => preview.querySelector<HTMLElement>(".k2b-scroll-area");

/** Returns the early view to the place its entry keeps, unless the reader has scrolled it or it ends above that place. */
export const returnToEntryPlace = (preview: HTMLElement, noteId: string) => {
  const kept = entryPlace(noteId);
  const scroller = scrollerOf(preview);
  if (!kept || kept === "top" || !scroller || earlyViewScrolled(preview)) return;
  const row = preview.querySelector(`[data-line="${kept.line}"]`);
  if (!row) return;
  scroller.scrollTop = row.getBoundingClientRect().top + kept.into - scroller.getBoundingClientRect().top;
  preview.dataset.returned = String(scroller.scrollTop);
};

/**
 * Where the note of this page opens; null for the heading of its address or its top. A view the reader left where
 * `returnToEntryPlace` put it counts as not scrolled, and the kept place decides: rows above it may have grown since, for
 * example with a font that came late, and WebKit does not make up for that.
 */
export const openingPlace = (preview: HTMLElement | null, noteId: string): ReadingPlace | null =>
  preview && earlyViewScrolled(preview) ? previewReadingPosition(preview) : entryPlace(noteId);
