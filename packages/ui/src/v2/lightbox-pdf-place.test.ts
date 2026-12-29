import { describe, expect, test } from "bun:test";
import { heightOf, placeAt, viewAt } from "./lightbox-pdf-place";

// Pages of 600 × 800 px in a view of 1000 × 500 px, 20 px around them and 10 px between them.
const view = { width: 1000, height: 500, inset: 20, gap: 10 };
/** The place a person reads at a scroll position: at the upper edge of the free room, which starts below the inset. */
const read = (all: ReturnType<typeof pages>, scroll: { left: number; top: number }) =>
  placeAt(all, view, { left: scroll.left + view.inset, top: scroll.top + view.inset });
const pages = (count: number, width = 600, height = 800) => Array.from({ length: count }, () => ({ width, height }));

describe("the reading place in a document", () => {
  test("a place leads back to its scroll position, also between two pages and beside a wide page", () => {
    for (const top of [0, 15, 20, 400, 819, 825, 1500, 1960])
      expect(viewAt(pages(3), view, read(pages(3), { left: 0, top }))).toMatchObject({ left: 0, top });
    const wide = pages(2, 1600);
    expect(viewAt(wide, view, read(wide, { left: 333, top: 90 }))).toMatchObject({ left: 333, top: 90 });
  });

  test("a place is a page and a share of it, so it holds in another format", () => {
    const place = read(pages(3), { left: 0, top: 810 + 200 });
    expect(place).toMatchObject({ page: 1, y: 0.25 });
    expect(viewAt(pages(3, 800, 1200), view, place).top).toBe(1210 + 300);
  });

  test("a page past the end is the last one, from its top", () => {
    const place = read(pages(6), { left: 0, top: 4 * 810 + 300 });
    expect(place.page).toBe(4);
    expect(viewAt(pages(2), view, place)).toEqual({ left: 0, top: 810, shown: [0, 1] });
  });

  test("the last pages stop at the end of the document", () => {
    expect(viewAt(pages(2), view, { page: 1, x: 0, y: 0.9 }).top).toBe(2 * 20 + 2 * 800 + 10 - 500);
    expect(viewAt(pages(1, 600, 200), view, { page: 0, x: 0, y: 0.5 })).toEqual({ left: 0, top: 0, shown: [0] });
  });

  test("the height counts the room around the pages and between them", () => {
    expect(heightOf(pages(1), view)).toBe(20 + 800 + 20);
    expect(heightOf(pages(3), view)).toBe(20 + 3 * 800 + 2 * 10 + 20);
  });

  test("it names every page in view, also the end of one in the room above", () => {
    expect(viewAt(pages(9, 600, 200), view, { page: 2, x: 0, y: 0 }).shown).toEqual([1, 2, 3, 4]);
    expect(viewAt([], view, { page: 0, x: 0, y: 0 })).toEqual({ left: 0, top: 0, shown: [] });
  });
});
