import type { SidebarTreeState } from "../../../../lib/sidebar-tree";

/** One way on from the open page: the note to read before or after it. */
export type BookPagerLink = { id: string; title: string };

/**
 * Where the open page stands in the reading order, as Book's end of page and its chapter line show it: the chapter it
 * belongs to (its top-level page, counted from 1) of all chapters, and the page to read before and after it.
 */
export type BookPager = { chapter: number; chapters: number; previous: BookPagerLink | null; next: BookPagerLink | null };

const link = (note: { id: string; title: string }): BookPagerLink => ({ id: note.id, title: note.title });

/**
 * The open page's place in the reading order, read from the levels Book's navigation already has (the way to the page
 * and its own sub-pages), so it needs no query of its own. Before it: the page before it on its level, else its
 * parent. After it: its first sub-page, else the next page on its level, else the next page after one of its parents.
 * A neighbour outside the loaded window of a level is unknown: that way stays out, it is never guessed.
 */
export const bookPager = (state: SidebarTreeState, selectedId: string | null): BookPager | null => {
  if (!selectedId) return null;
  const levelOf = (parentId: string | null) => state.levels.find((level) => level.parentId === parentId);
  const placeOf = (id: string) => {
    for (const level of state.levels) {
      const index = level.items.findIndex((item) => item.id === id);
      if (index >= 0) return { level, index };
    }
    return null;
  };
  const place = placeOf(selectedId);
  if (!place) return null;

  // the chapter: the top-level page on the way to the open page
  let top = place;
  while (top.level.parentId !== null) {
    const up = placeOf(top.level.parentId);
    if (!up) break;
    top = up;
  }
  const chapters = levelOf(null)?.total ?? 0;
  const chapter = top.level.parentId === null ? top.level.offset + top.index + 1 : 0;

  const before = place.level.items[place.index - 1];
  const parent = place.level.parentId ? placeOf(place.level.parentId) : null;
  const previous = before ? link(before) : parent ? link(parent.level.items[parent.index]!) : null;

  const firstChild = levelOf(selectedId)?.items[0];
  let next: BookPagerLink | null = firstChild ? link(firstChild) : null;
  // after the page and its sub-pages: the next page on its level, else after one of its parents
  for (let at: typeof place | null = place; !next && at; at = at.level.parentId ? placeOf(at.level.parentId) : null) {
    const after = at.level.items[at.index + 1];
    if (after) next = link(after);
  }
  return { chapter, chapters, previous, next };
};
