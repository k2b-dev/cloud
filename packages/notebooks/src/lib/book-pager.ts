import type { SidebarLevel, SidebarNote } from "./sidebar-tree";

/** One way on from the open page: the note to read before or after it. */
export type BookPagerLink = { id: string; title: string };

/**
 * Where the open page stands in the reading order, as Book's end of page and its chapter line show it: the chapter it
 * belongs to (its top-level page, counted from 1) of all chapters, and the page to read before and after it.
 */
export type BookPager = { chapter: number; chapters: number; previous: BookPagerLink | null; next: BookPagerLink | null };

const link = (note: { id: string; title: string }): BookPagerLink => ({ id: note.id, title: note.title });

/**
 * The open page's place in the reading order, read from the levels Book's navigation already holds (the way to the
 * page and, once loaded, its own sub-pages). A missing window leaves the corresponding link out until it loads.
 */
export const bookPager = (
  levels: readonly SidebarLevel[],
  selectedId: string | null,
  previousLevels: readonly SidebarLevel[] = [],
  missing?: (parentId: string | null, offset: number, last: boolean) => void,
): BookPager | null => {
  if (!selectedId) return null;
  const levelOf = (parentId: string | null) => levels.find((level) => level.parentId === parentId);
  const placeOf = (id: string) => {
    for (const level of levels) {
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

  const before =
    place.level.items[place.index - 1] ??
    previousLevels.find((level) => level.parentId === place.level.parentId && level.offset === place.level.offset - 1)?.items[0];
  if (!before && place.level.offset > 0) missing?.(place.level.parentId, place.level.offset - 1, false);
  const parent = place.level.parentId ? placeOf(place.level.parentId) : null;
  // the first loaded row of a window that starts later has an unknown page before it
  const previous = before
    ? lastPage(
        before,
        (id) => {
          const open = levelOf(id);
          if (open && open.offset + open.items.length === open.total) return open;
          return previousLevels.find((level) => level.parentId === id) ?? open;
        },
        missing,
      )
    : place.level.offset > 0
      ? null
      : parent
        ? link(parent.level.items[parent.index]!)
        : null;

  return { chapter, chapters, previous, next: nextOf(place, levelOf, placeOf) };
};

// The last descendant of the previous sibling immediately precedes the open page in depth-first order.
const lastPage = (
  sibling: SidebarNote,
  levelOf: (id: string) => SidebarLevel | undefined,
  missing?: (parentId: string, offset: number, last: boolean) => void,
): BookPagerLink | null => {
  let page = sibling;
  const seen = new Set<string>();
  while (page.hasChildren) {
    if (seen.has(page.id)) return null;
    seen.add(page.id);
    const children = levelOf(page.id);
    if (!children || children.offset + children.items.length < children.total) {
      missing?.(page.id, children ? children.total - 1 : 0, true);
      return null;
    }
    const last = children.items.at(-1);
    if (!last) return null;
    page = last;
  }
  return link(page);
};

/** Windows used only by Back never become open branches. The server can read the last row directly.
 * The browser may need the first row to learn the size. Bound the walk like ancestorIds. */
export async function previousBookLevels<T extends SidebarLevel>(
  levels: T[],
  selectedId: string | null,
  read: (parentId: string | null, offset: number, last: boolean) => Promise<T>,
  stale = () => false,
) {
  const extra: T[] = [];
  for (let step = 0; step <= 2 * 256; step++) {
    const requests: { parentId: string | null; offset: number; last: boolean }[] = [];
    bookPager(levels, selectedId, extra, (parentId, offset, last) => requests.push({ parentId, offset, last }));
    const request = requests[0];
    if (!request || stale()) return extra;
    const page = await read(request.parentId, request.offset, request.last);
    if (!page.items.length) return extra;
    if (extra[0]?.parentId === page.parentId) extra.shift();
    extra.unshift(page);
  }
  throw new Error("Reading order exceeds maximum tree depth");
}

type Place = { level: SidebarLevel; index: number };

const nextOf = (
  place: Place,
  levelOf: (parentId: string | null) => SidebarLevel | undefined,
  placeOf: (id: string) => Place | null,
): BookPagerLink | null => {
  const note = place.level.items[place.index]!;
  if (note.hasChildren) {
    const below = levelOf(note.id);
    // a window that starts later does not hold the first sub-page
    return below?.offset === 0 && below.items[0] ? link(below.items[0]) : null;
  }
  // after the page: the next page on its level, else after one of its parents
  for (let at: Place | null = place; at; at = at.level.parentId ? placeOf(at.level.parentId) : null) {
    const after = at.level.items[at.index + 1];
    if (after) return link(after);
    // the last loaded row of a window that ends early has an unknown page after it
    if (at.level.offset + at.level.items.length < at.level.total) return null;
  }
  return null;
};
