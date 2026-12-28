import { earlyViewScrolled } from "./early-input";
import { previewReadingPosition, type ReadingPlace } from "./reading-position";

/**
 * Where a note was read stands in its history entry, so Back, Forward and a reload return there. This file holds the
 * rule: an entry holds the place of the note it shows from the moment it shows it, and a step to another entry goes to
 * the place of that entry, also when both show the same note at the same address. A note opens where the person has
 * scrolled its early view, else at the place its entry keeps, else at the heading its address names, else at its top.
 * Each note writes and reads only its own place, also in an entry that another note left to it, as after a Back that
 * failed. An entry without a place is one nobody scrolled in: the top is a place like any other.
 */
const KEY = "notebooks.reading";
/** Tells two entries with the same address apart. The entry of a dialog copies it, and so belongs to the one below. */
const VISIT = "notebooks.visit";

const recordOf = (value: unknown): Record<string, unknown> => (value !== null && typeof value === "object" ? { ...value } : {});
const placesOf = () => recordOf(recordOf(window.history.state)[KEY]);

/** The place this note keeps in the current entry; null while nobody has scrolled it there. */
export const entryPlace = (noteId: string): ReadingPlace | null => {
  const kept = placesOf()[noteId];
  if (kept === "top") return kept;
  const { line, into } = recordOf(kept);
  return typeof line === "number" && Number.isInteger(line) && line > 0 && typeof into === "number" ? { line, into } : null;
};

const addToEntry = (state: Record<string, unknown>) => {
  try {
    window.history.replaceState({ ...recordOf(window.history.state), ...state }, "");
  } catch {
    // A browser limits how often a page may write its history. The next scroll keeps the place.
  }
};

/** Null takes away a place from an earlier visit. */
export const keepEntryPlace = (noteId: string, place: ReadingPlace | null) => {
  const { [noteId]: kept = null, ...others } = placesOf();
  if (JSON.stringify(kept) === JSON.stringify(place)) return;
  addToEntry({ [KEY]: place ? { ...others, [noteId]: place } : others });
};

/** The mark of the current entry; null for one that no note has taken yet. */
export const entryVisit = (): string | null => {
  const visit = recordOf(window.history.state)[VISIT];
  return typeof visit === "string" ? visit : null;
};

/** Marks the current entry, unless it has a mark, and returns its mark. */
export const markEntry = (): string => {
  const marked = entryVisit();
  if (marked) return marked;
  const visit = Math.random().toString(36).slice(2);
  addToEntry({ [VISIT]: visit });
  return visit;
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
