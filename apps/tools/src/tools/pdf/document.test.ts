import { describe, expect, test } from "bun:test";
import {
  type Layout,
  movePages,
  pagesOf,
  rotatePages,
  startWith,
  step,
  stepPages,
  suggestedName,
  UNDO_STEPS,
  undo,
  validName,
} from "./document";

const five = pagesOf(
  "f",
  Array.from({ length: 5 }, (_, index) => ({ number: index + 1, width: 595, height: 842, rotation: 0 })),
);
const order = (layout: Layout) => layout.map((page) => page.page).join(" ");
const keys = (...pages: number[]) => new Set(pages.map((page) => `f:${page}`));

describe("the pages of the new PDF", () => {
  test("chosen pages move together and keep their order", () => {
    expect(order(movePages(five, keys(1, 4), 3))).toBe("2 3 1 4 5");
    expect(order(movePages(five, keys(5, 2), 0))).toBe("2 5 1 3 4");
    expect(movePages(five, keys(2), 1)).toBe(five);
    expect(movePages(five, keys(2), 2)).toBe(five);
  });

  test("a step moves earlier, later, to the start and to the end", () => {
    expect(order(stepPages(five, keys(3), "earlier"))).toBe("1 3 2 4 5");
    expect(order(stepPages(five, keys(1), "later"))).toBe("2 1 3 4 5");
    expect(order(stepPages(five, keys(4), "start"))).toBe("4 1 2 3 5");
    expect(order(stepPages(five, keys(1), "end"))).toBe("2 3 4 5 1");
    expect(stepPages(five, keys(1), "earlier")).toBe(five);
    expect(stepPages(five, keys(5), "later")).toBe(five);
    expect(stepPages(five, new Set(), "start")).toBe(five);
  });

  test("turns add up and end upright again", () => {
    const once = rotatePages(five, keys(1), -90);
    expect(once[0]!.turn).toBe(270);
    expect(rotatePages(once, keys(1), 90)[0]!.turn).toBe(0);
    expect(once[1]!.turn).toBe(0);
  });

  test("undo takes back the last step, and a step that changed nothing is none", () => {
    let history = startWith(five);
    expect(undo(history)).toBe(history);
    history = step(history, rotatePages(history.now, keys(1), 90));
    history = step(history, movePages(history.now, keys(2), 1));
    expect(history.before).toHaveLength(1);
    expect(undo(history).now).toBe(five);
    for (let count = 0; count < UNDO_STEPS + 5; count++) history = step(history, rotatePages(history.now, keys(1), 90));
    expect(history.before).toHaveLength(UNDO_STEPS);
  });

  test("the new file has a name that ends in .pdf and is no path", () => {
    expect(suggestedName("Report.PDF", "edited")).toBe("Report-edited.pdf");
    for (const name of ["a.pdf", " Ein Bericht.PDF "]) expect(validName(name)).toBe(true);
    for (const name of ["", ".pdf", "a", "a/b.pdf", "a\\b.pdf"]) expect(validName(name)).toBe(false);
  });
});
