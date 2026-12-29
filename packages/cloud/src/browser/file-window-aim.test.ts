import { describe, expect, test } from "bun:test";
import { AIM_MS, createAim, type Target } from "./file-window-aim";

let time = 0;
const start = () => {
  time = 0;
  return createAim(() => time);
};
/** Rows of 20 px below each other, from `top` on. */
const rows = (keys: readonly string[], top = 0): Target[] =>
  keys.map((key, at) => ({ key, left: 0, right: 100, top: top + at * 20, bottom: top + at * 20 + 20 }));
const at = (y: number) => ({ x: 10, y });

describe("a press counts only for what stood under the pointer, at this place, for a moment", () => {
  const before: { name: string; targets?: Target[] }[] = [
    { name: "nothing", targets: [] },
    { name: "something else", targets: rows(["other"]) },
    { name: "the same thing at another place", targets: rows(["other", "file"]) },
    { name: "the same thing below something that floats above it", targets: [...rows(["file"]), ...rows(["notice"])] },
    { name: "no window" },
  ];
  for (const { name, targets } of before)
    test(`after ${name}`, () => {
      const aim = start();
      if (targets) aim.see(targets);
      time = 1_000;
      aim.see(rows(["file"]));
      expect(aim.means("file", at(10), time)).toBe(false);
      time += AIM_MS - 1;
      expect(aim.means("file", at(10), time)).toBe(false);
      time += 1;
      expect(aim.means("file", at(10), time)).toBe(true);
    });

  test("what goes and comes back in between starts anew, and what stays counts all the while", () => {
    const aim = start();
    aim.see(rows(["stays", "file"]));
    time = 1_000;
    aim.see(rows(["stays"]));
    time = 1_050;
    aim.see(rows(["stays", "file"]));
    time = 1_050 + AIM_MS - 1;
    expect(aim.means("stays", at(10), time)).toBe(true);
    expect(aim.means("file", at(30), time)).toBe(false);
    time += 1;
    expect(aim.means("file", at(30), time)).toBe(true);
  });

  test("a press that the busy page hears of late counts for what stood there when it began", () => {
    const aim = start();
    aim.see(rows(["file"]));
    time = 1_000;
    aim.see(rows(["next"]));
    time = 1_500;
    aim.see(rows(["next"]));
    expect(aim.means("next", at(10), 1_000 + AIM_MS - 1)).toBe(false);
    expect(aim.means("next", at(10), 1_000 + AIM_MS)).toBe(true);
  });

  test("many changes elsewhere take nothing from what stays", () => {
    const aim = start();
    for (time = 0; time <= 1_000; time += 10) aim.see([...rows(["stays"]), ...rows([`row ${time}`], 20)]);
    expect(aim.means("stays", at(10), time)).toBe(true);
    expect(aim.means("row 1000", at(30), time)).toBe(false);
  });
});
