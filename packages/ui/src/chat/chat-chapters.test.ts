import { describe, expect, test } from "bun:test";
import { chapterAt, chapterForKey, chapterRail, chapterWindow, readingChapter, revealedScrollTop } from "./chat-chapters";

describe("chapter marks", () => {
  test("take at most half the reading height and stand in its middle", () => {
    expect(chapterRail(126, 800)).toEqual({ height: 400, top: 200, scrolls: true });
    expect(chapterRail(12, 800)).toEqual({ height: 120, top: 340, scrolls: false });
    expect(chapterRail(40, 801)).toEqual({ height: 400, top: 201, scrolls: false });
    // Before the browser has laid the chat out there is no rail.
    expect(chapterRail(126, 0).height).toBe(0);
  });

  test("answer for every pixel of the rail", () => {
    const hit = Array.from({ length: 400 }, (_, y) => chapterAt(126, 253, y));
    expect(hit.every((index) => index !== undefined)).toBe(true);
    expect(hit[0]).toBe(25);
    expect(hit.at(-1)).toBe(65);
    expect(chapterAt(3, 0, 31)).toBeUndefined();
  });

  test("draw a bounded number of marks of a conversation of any length", () => {
    for (const scrollTop of [0, 5_000, 99_600]) {
      const { from, to } = chapterWindow(10_000, scrollTop, 400);
      expect(from).toBeLessThanOrEqual(scrollTop / 10);
      expect(to).toBeGreaterThanOrEqual(Math.min(10_000, scrollTop / 10 + 40));
      expect(to - from).toBeLessThan(60);
    }
  });

  test("bring a mark into view clear of the fade and move only when needed", () => {
    expect(revealedScrollTop(50, 126, 400, 400)).toBe(400);
    expect(revealedScrollTop(40, 126, 400, 400)).toBe(370);
    expect(revealedScrollTop(90, 126, 400, 400)).toBe(540);
    expect(revealedScrollTop(0, 126, 400, 400)).toBe(0);
    expect(revealedScrollTop(125, 126, 0, 400)).toBe(860);
    // All marks fit.
    expect(revealedScrollTop(6, 7, 0, 70)).toBe(0);
  });

  test("follow the navigation keys and clamp at the ends", () => {
    expect(chapterForKey("ArrowUp", 0, 126, 400)).toBe(0);
    expect(chapterForKey("ArrowDown", 5, 126, 400)).toBe(6);
    expect(chapterForKey("PageDown", 5, 126, 400)).toBe(44);
    expect(chapterForKey("PageUp", 5, 126, 400)).toBe(0);
    expect(chapterForKey("End", 5, 126, 400)).toBe(125);
    expect(chapterForKey("Tab", 5, 126, 400)).toBeUndefined();
  });

  test("name the last chapter that passed the reading line", () => {
    const anchors = [
      { id: "1", top: -200 },
      { id: "3", top: 100 },
      { id: "5", top: 420 },
    ];
    expect(readingChapter(anchors, 600)).toBe("3");
    expect(readingChapter([{ id: "9", top: 500 }], 600)).toBe("9");
    expect(readingChapter([], 600)).toBeUndefined();
  });
});
