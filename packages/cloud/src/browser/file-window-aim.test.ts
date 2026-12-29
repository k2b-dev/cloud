import { describe, expect, test } from "bun:test";
import { AIM_MS, type Area, createAim, type Target } from "./file-window-aim";

let time = 0;
const start = () => {
  time = 0;
  return createAim(() => time);
};
/** Rows of 20 px below each other, from `top` on. */
const rows = (keys: readonly string[], top = 0, area?: string): Target[] =>
  keys.map((key, at) => ({ key, left: 0, right: 100, top: top + at * 20, bottom: top + at * 20 + 20, area }));
const none = new Map<string, Area>();
const at = (y: number) => ({ x: 10, y });
const list = (y: number, height = 100): Area => ({ left: 0, right: 100, top: 0, bottom: height, x: 0, y });

describe("a press means what stood there", () => {
  test("whatever takes the place of something else is not meant until it stood there for a moment", () => {
    const aim = start();
    aim.see({ targets: rows(["a", "b", "c"]), areas: none });
    time = 1_000;
    // The first one goes, and the others move up.
    aim.see({ targets: rows(["b", "c"]), areas: none });
    expect(aim.means("b", at(10))).toBe(false);
    expect(aim.means("c", at(30))).toBe(false);
    time += AIM_MS - 1;
    expect(aim.means("b", at(10))).toBe(false);
    time += 1;
    expect(aim.means("b", at(10))).toBe(true);
  });

  test("something new in an empty place is meant at once, and what did not move stays meant", () => {
    const aim = start();
    aim.see({ targets: rows(["a"]), areas: none });
    time = 1_000;
    aim.see({ targets: rows(["a", "b"]), areas: none });
    expect(aim.means("a", at(10))).toBe(true);
    expect(aim.means("b", at(30))).toBe(true);
    // The place below is empty, but "b" was aimed at somewhere else.
    aim.see({ targets: rows(["a", "c", "b"]), areas: none });
    expect(aim.means("b", at(50))).toBe(false);
    expect(aim.means("c", at(30))).toBe(false);
  });

  test("what came between and went again counts too, and so does what floated above", () => {
    const aim = start();
    aim.see({ targets: rows(["a", "b"]), areas: none });
    time = 1_000;
    aim.see({ targets: [...rows(["a", "b"]), ...rows(["notice"], 20)], areas: none });
    time = 1_900;
    aim.see({ targets: rows(["a", "b"]), areas: none });
    expect(aim.means("a", at(10))).toBe(true);
    expect(aim.means("b", at(30))).toBe(false);
  });

  test("the person's own scrolling moves the rows without a doubt, a jump of the list does not", () => {
    const aim = start();
    aim.see({ targets: rows(["a", "b", "c"], 0, "list"), areas: new Map([["list", list(0)]]) });
    time = 1_000;
    aim.see({ targets: rows(["a", "b", "c"], -20, "list"), areas: new Map([["list", list(20)]]) });
    expect(aim.means("b", at(10))).toBe(true);
    aim.jumped("list", { x: 0, y: 20 });
    aim.see({ targets: rows(["a", "b", "c"], -40, "list"), areas: new Map([["list", list(40)]]) });
    expect(aim.means("c", at(10))).toBe(false);
  });

  test("rows that are scrolled out of their list hide nothing below it", () => {
    const aim = start();
    aim.see({ targets: rows(["a", "b", "c"], 0, "list"), areas: new Map([["list", list(0, 40)]]) });
    time = 1_000;
    aim.see({ targets: [...rows(["a", "b", "c"], 0, "list"), ...rows(["add"], 40)], areas: new Map([["list", list(0, 40)]]) });
    expect(aim.means("add", at(50))).toBe(true);
  });
});
