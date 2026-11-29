import { expect, test } from "bun:test";
import type { SidebarLevel, SidebarNote, SidebarTreeState } from "../../../../lib/sidebar-tree";
import { bookPager } from "./book-pager";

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
const state = (levels: SidebarLevel[]): SidebarTreeState => ({ total: 9, levels, expandedIds: ["we0002"] });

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

test("no open page, or one the navigation does not hold, has no place", () => {
  expect(bookPager(state([top]), null)).toBeNull();
  expect(bookPager(state([top]), "zz9999")).toBeNull();
});
