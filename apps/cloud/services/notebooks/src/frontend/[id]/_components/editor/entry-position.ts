import type { ReadingPosition } from "./reading-position";

/** Where a history entry keeps the place its note was read at, so Back, Forward and a reload return there. */
const KEY = "notebooks.reading";

const entryState = (): Record<string, unknown> => {
  const state: unknown = window.history.state;
  return state !== null && typeof state === "object" ? { ...state } : {};
};

/** The place kept in the current entry; null for another note, for the top, and for an entry nobody read yet. */
export const entryPosition = (noteId: string): ReadingPosition | null => {
  const kept = entryState()[KEY];
  if (kept === null || typeof kept !== "object") return null;
  if (!("noteId" in kept && "line" in kept && "into" in kept) || kept.noteId !== noteId) return null;
  const { line, into } = kept;
  return typeof line === "number" && Number.isInteger(line) && line > 0 && typeof into === "number" ? { line, into } : null;
};

export const keepEntryPosition = (noteId: string, position: ReadingPosition | null) => {
  const before = entryPosition(noteId);
  if (before?.line === position?.line && before?.into === position?.into) return;
  try {
    window.history.replaceState({ ...entryState(), [KEY]: position && { noteId, ...position } }, "");
  } catch {
    // A browser limits how often a page may write its history. The next scroll keeps the place.
  }
};

/** Returns the early view to the kept place, unless the reader has scrolled it, its address names a heading, or it ends above that place. */
export const returnToEntryPosition = (preview: HTMLElement, noteId: string) => {
  const kept = entryPosition(noteId);
  const scroller = preview.querySelector<HTMLElement>(".k2b-scroll-area");
  const row = kept && preview.querySelector(`[data-line="${kept.line}"]`);
  if (!kept || !scroller || !row || scroller.scrollTop >= 1 || window.location.hash) return;
  scroller.scrollTop = row.getBoundingClientRect().top + kept.into - scroller.getBoundingClientRect().top;
};
