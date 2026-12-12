import { expect, test } from "bun:test";
import { bookPager, previousBookLevels } from "./book-pager";
import type { SidebarLevel, SidebarNote } from "./sidebar-tree";

const note = (id: string, parentId: string | null, title: string, hasChildren = false): SidebarNote => ({
  id,
  parentId,
  title,
  position: 0,
  hasChildren,
  createdAt: "2026-10-01T10:00:00.000Z",
  updatedAt: "2026-10-01T10:00:00.000Z",
  lockedAt: null,
});
const level = (parentId: string | null, items: SidebarNote[], offset = 0, total = items.length): SidebarLevel => ({
  parentId,
  total,
  offset,
  items,
});
// Überblick · Wareneingang (Rampe 2, Lieferanten) · Tourenplanung, seven chapters in all
const top = level(
  null,
  [note("ov0001", null, "Überblick"), note("we0002", null, "Wareneingang", true), note("tp0003", null, "Tourenplanung")],
  0,
  7,
);
const inbound = level("we0002", [note("ra0004", "we0002", "Rampe 2"), note("li0005", "we0002", "Lieferanten")]);
const state = (levels: SidebarLevel[]) => levels;

test("a chapter with sub-pages: back to the page before it, on to its first sub-page, chapter 2 of 7", () => {
  expect(bookPager(state([top, inbound]), "we0002")).toEqual({
    chapter: 2,
    chapters: 7,
    previous: { id: "ov0001", title: "Überblick" },
    next: { id: "ra0004", title: "Rampe 2" },
  });
});

test("a sub-page: back to its parent when it is the first, on past the parent's sub-pages to the next chapter", () => {
  expect(bookPager(state([top, inbound]), "ra0004")).toMatchObject({
    chapter: 2,
    previous: { id: "we0002" },
    next: { id: "li0005" },
  });
  expect(bookPager(state([top, inbound]), "li0005")).toMatchObject({
    chapter: 2,
    previous: { id: "ra0004" },
    next: { id: "tp0003", title: "Tourenplanung" },
  });
});

test("the first page has no way back; a page whose neighbour lies outside the loaded window offers none", () => {
  expect(bookPager(state([top]), "ov0001")).toMatchObject({ chapter: 1, previous: null, next: { id: "we0002" } });
  // the window shows rows 40-41 of 60: the page before row 40 is not loaded, so Back stays out
  const window = level(null, [note("a00040", null, "A"), note("b00041", null, "B")], 40, 60);
  expect(bookPager(state([window]), "a00040")).toEqual({ chapter: 41, chapters: 60, previous: null, next: { id: "b00041", title: "B" } });
});

test("sub-pages not loaded yet, or a level that goes on past its window, leave the way on unknown", () => {
  // Wareneingang has sub-pages, but its level is not loaded: Weiter does not skip them to Tourenplanung
  expect(bookPager(state([top]), "we0002")).toMatchObject({ previous: { id: "ov0001" }, next: null });
  // the window below Wareneingang starts at row 4: its first sub-page is not loaded, and row 4 is not the way on
  expect(bookPager(state([top, level("we0002", inbound.items, 3, 5)]), "we0002")).toMatchObject({ next: null });
  // the window shows rows 1-2 of 5 below Wareneingang: the page after Lieferanten is not loaded
  const part = level("we0002", inbound.items, 0, 5);
  expect(bookPager(state([top, part]), "li0005")).toMatchObject({ previous: { id: "ra0004" }, next: null });
  // a window that starts later: the page before its first row is not loaded, and is not the parent either
  const later = level("we0002", inbound.items, 3, 5);
  expect(bookPager(state([top, later]), "ra0004")).toMatchObject({ previous: null, next: { id: "li0005" } });
});

test("no open page, or one the navigation does not hold, has no place", () => {
  expect(bookPager(state([top]), null)).toBeNull();
  expect(bookPager(state([top]), "zz9999")).toBeNull();
});

test("Back reverses Next across chapters, descending to the last page even in a partial window", () => {
  expect(bookPager([top], "tp0003")?.previous).toBeNull();
  expect(bookPager([top, { ...inbound, total: 5 }], "tp0003")?.previous).toBeNull();
  expect(bookPager([top, inbound], "tp0003")?.previous?.id).toBe("li0005");
  const branch = level("we0002", [note("li0005", "we0002", "B", true)], 4, 5);
  const end = level("li0005", [note("end006", "li0005", "C")]);
  expect(bookPager([top, branch, end], "tp0003")?.previous?.id).toBe("end006");
  expect(bookPager([top, branch, end], "end006")?.next?.id).toBe("tp0003");
});

test("Back can cross a window boundary and a folded chapter without moving the open window", async () => {
  const visible = level(null, [top.items[2]!], 2, 3);
  const extra = await previousBookLevels([visible], "tp0003", async (parent, offset) => {
    const source = parent === null ? top : inbound;
    return level(parent, [source.items[offset]!], offset, source.total);
  });
  expect(extra).toHaveLength(2);
  expect(bookPager([visible], "tp0003", extra)).toMatchObject({ chapter: 3, previous: { id: "li0005" } });
  expect(visible.items).toHaveLength(1);
});
