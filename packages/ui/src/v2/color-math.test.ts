import { describe, expect, spyOn, test } from "bun:test";
import { type ColorFill, createAnswers, createColorEdit } from "./color-edit";
import { codeHsv, colorAt, type Hsv, hslHsv, hsvCode, hsvHsl, placeOf, restingAngle, turned } from "./color-math";
import { wholeNumber } from "./color-number";

// A colour goes through the wheel, RGB, HSL and back without a change of its code: looking at it never saves anything.

const grey: Hsv = { hue: 217, saturation: 40, brightness: 50 };
/** Numbers that look random and are the same in every run. */
const numbers = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const code = (...channels: number[]) => `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
const colours = () => {
  const next = numbers(7406);
  const byte = (most = 255) => Math.floor(next() * (most + 1));
  return [
    ...Array.from({ length: 4000 }, () => code(byte(), byte(), byte())),
    // very dark ones and greys, where the steps of a code are the widest
    ...Array.from({ length: 1000 }, () => code(byte(6), byte(6), byte(6))),
    ...Array.from({ length: 256 }, (_, grey) => code(grey, grey, grey)),
  ];
};

describe("the numbers of the wheel", () => {
  test("five thousand colours keep their code on every way and back", () => {
    for (const colour of colours()) {
      const hsv = codeHsv(colour, grey);
      expect([colour, hsvCode(hsv)]).toEqual([colour, colour]);
      // the place in the triangle
      expect([colour, hsvCode(colorAt(placeOf(hsv), hsv))]).toEqual([colour, colour]);
      // hue, saturation and lightness
      expect([colour, hsvCode(hslHsv(hsvHsl(hsv)))]).toEqual([colour, colour]);
    }
  });

  test("a grey keeps the hue chosen before, and black its saturation too", () => {
    expect(codeHsv("#808080", grey)).toMatchObject({ hue: 217, saturation: 0 });
    expect(codeHsv("#ffffff", grey)).toEqual({ hue: 217, saturation: 0, brightness: 100 });
    expect(codeHsv("#000000", grey)).toEqual({ hue: 217, saturation: 40, brightness: 0 });
    expect(hslHsv([217, 0, 50])).toMatchObject({ hue: 217, saturation: 0 });
    // black in HSL keeps a saturation that gives the same one back
    const black = hslHsv([217, 25, 0]);
    expect(black).toEqual({ hue: 217, saturation: 40, brightness: 0 });
    expect(hsvHsl(black)).toEqual([217, 25, 0]);
  });

  test("the corners of the triangle are the pure hue, white and black, and a place beyond an edge is on it", () => {
    const corner = (x: number, y: number) => hsvCode(colorAt(turned({ x, y }, 217), grey));
    expect(corner(0.9, 0)).toBe(hsvCode({ hue: 217, saturation: 100, brightness: 100 }));
    expect(corner(-0.5, 0.9)).toBe("#ffffff");
    expect(corner(-0.5, -0.9)).toBe("#000000");
    expect(colorAt({ x: 2, y: 2 }, { ...grey, hue: 0 }).brightness).toBeCloseTo(100);
  });

  test("a turn rests at every eighth of the circle, is free between them and stays within one circle", () => {
    expect([39, 41, 45, 51].map(restingAngle)).toEqual([45, 45, 45, 45]);
    expect([38, 52, 67.4, 100].map(restingAngle)).toEqual([38, 52, 67, 100]);
    expect([357, 360, 366, 367, -3, -20, -90].map(restingAngle)).toEqual([0, 0, 0, 7, 0, 340, 270]);
  });

  test("a number is a whole one within its range, with or without its unit", () => {
    expect(["0", "359", "12 °", "7%", "360", "1.5", "-1", "1e2", "", "12px"].map((text) => wholeNumber(text, 359))).toEqual([
      0,
      359,
      12,
      7,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("one change is one save", () => {
  /** A change with its caller, which takes a colour at once, or `late`: then it waits until `answer`. */
  const start = (late = false) => {
    let fill: ColorFill = { color: "#111111" };
    const heard: string[] = [];
    const waiting: ColorFill[] = [];
    const answers = createAnswers(fill);
    const take = (next: ColorFill) => {
      fill = next;
      return edit.arrived(next, answers.hear(next));
    };
    const edit = createColorEdit({
      value: () => fill,
      coming: answers.coming,
      change: (next) => {
        heard.push(`change ${next.color}`);
        answers.tell(next, { color: true, gradient: !!next.gradient });
        if (late) waiting.push(next);
        else take(next);
      },
      save: (next) => heard.push(`save ${next.color}`),
    });
    const drag = (...colors: string[]) => {
      edit.begin("drag");
      for (const color of colors) edit.set({ color });
    };
    const from = (color: string) => take({ color });
    const answer = () => waiting.splice(0).map(take);
    return { edit, heard, now: () => fill, from, drag, answer, take };
  };

  test("many steps are saved once at the end, and a way back to the start is no change", () => {
    const { edit, heard } = start();
    edit.begin("drag");
    for (const color of ["#222222", "#333333", "#333333"]) edit.set({ color });
    edit.finish();
    edit.finish();
    expect(heard).toEqual(["change #222222", "change #333333", "save #333333"]);
    edit.begin("drag");
    for (const color of ["#444444", "#333333"]) edit.set({ color });
    edit.finish();
    expect(heard.slice(3)).toEqual(["change #444444", "change #333333"]);
  });

  test("a key that is held is one change, another key or a press begins the next", () => {
    const { edit, heard } = start();
    for (const color of ["#222222", "#333333"]) edit.step("hue", { color });
    edit.step("area", { color: "#444444" });
    edit.once({ color: "#555555" });
    expect(heard.filter((what) => what.startsWith("save"))).toEqual(["save #333333", "save #444444", "save #555555"]);
  });

  test("taking a change back saves nothing and returns to a colour that came from elsewhere meanwhile", () => {
    const { edit, heard, now, from } = start();
    edit.begin("drag");
    edit.set({ color: "#222222" });
    edit.set({ color: "#333333" });
    // the echo of an own step is not from elsewhere
    expect(from("#222222")).toBe(false);
    edit.cancel();
    expect(now().color).toBe("#111111");
    edit.begin("drag");
    edit.set({ color: "#444444" });
    expect(from("#abcdef")).toBe(true);
    edit.cancel();
    expect(now().color).toBe("#abcdef");
    expect(heard.filter((what) => what.startsWith("save"))).toEqual([]);
  });

  test("a colour that came from elsewhere is another one than the start: the way back to the start is saved", () => {
    const { edit, heard, from, drag } = start();
    drag("#222222");
    expect(from("#abcdef")).toBe(true);
    edit.set({ color: "#111111" });
    edit.finish();
    expect(heard).toEqual(["change #222222", "change #111111", "save #111111"]);
  });

  test("a caller that answers late: its answer to the change before is not a colour from elsewhere", () => {
    const { edit, heard, now, drag, answer } = start(true);
    drag("#222222");
    edit.finish();
    drag("#333333");
    expect(answer()).toEqual([false, false]);
    edit.finish();
    expect(heard).toEqual(["change #222222", "save #222222", "change #333333", "save #333333"]);
    expect(now().color).toBe("#333333");
  });

  test("a caller that answers late: the way back to its old value is a change, and Escape returns to the colour before", () => {
    const back = start(true);
    back.drag("#222222");
    back.edit.finish();
    back.drag("#333333", "#111111");
    back.edit.finish();
    back.answer();
    expect(back.heard.slice(2)).toEqual(["change #333333", "change #111111", "save #111111"]);
    expect(back.now().color).toBe("#111111");
    const taken = start(true);
    taken.drag("#222222");
    taken.edit.finish();
    taken.drag("#333333");
    taken.edit.cancel();
    taken.answer();
    expect(taken.heard.slice(2)).toEqual(["change #333333", "change #222222"]);
    expect(taken.now().color).toBe("#222222");
  });

  test("a caller that answers late: its old value, chosen right after another colour, is told and saved", () => {
    const { edit, heard, now, answer } = start(true);
    edit.once({ color: "#222222" });
    edit.once({ color: "#111111" });
    answer();
    expect(heard.slice(2)).toEqual(["change #111111", "save #111111"]);
    expect(now().color).toBe("#111111");
  });

  test("a caller that answers late: after a colour from elsewhere the picker follows it until somebody moves", () => {
    const { edit, heard, now, from, drag, answer } = start(true);
    drag("#222222");
    expect(from("#abcdef")).toBe(true);
    expect(answer()).toEqual([true]);
    edit.finish();
    expect([heard.at(-1), now().color]).toEqual(["save #222222", "#222222"]);
  });

  test("a caller that passes the colour and the gradient back one after the other has answered with each of them", () => {
    const { edit, heard, take } = start(true);
    const gradient = { to: "#444444", angle: 90 };
    edit.once({ color: "#222222", gradient });
    edit.begin("turn");
    // what the turn does not set is the colour chosen before, which is still on its way
    expect(edit.now()).toEqual({ color: "#222222", gradient });
    edit.set({ color: "#222222", gradient: { ...gradient, angle: 91 } });
    expect([take({ color: "#222222" }), take({ color: "#222222", gradient })]).toEqual([false, false]);
    edit.finish();
    expect(heard.at(-1)).toBe("save #222222");
  });

  test("a value the caller took a while ago and sets again by itself comes from elsewhere, an echo right after it does not", () => {
    const clock = spyOn(performance, "now").mockReturnValue(0);
    try {
      const { edit, heard, from, drag } = start();
      drag("#222222", "#333333");
      // the answers of a server to both steps, after the page has shown them at once
      expect(["#222222", "#333333"].map(from)).toEqual([false, false]);
      edit.finish();
      expect(heard.at(-1)).toBe("save #333333");
      clock.mockReturnValue(60_000);
      drag("#444444");
      expect(from("#222222")).toBe(true);
      edit.finish();
      expect(heard.at(-1)).toBe("save #222222");
    } finally {
      clock.mockRestore();
    }
  });

  test("a colour the caller did not take can be asked for again, and after a while Escape returns to its value", () => {
    const clock = spyOn(performance, "now").mockReturnValue(0);
    try {
      const { edit, heard, drag } = start(true);
      for (const _ of [1, 2]) edit.once({ color: "#222222" });
      expect(heard).toEqual(["change #222222", "save #222222", "change #222222", "save #222222"]);
      clock.mockReturnValue(60_000);
      drag("#333333");
      edit.cancel();
      expect(heard.slice(4)).toEqual(["change #333333", "change #111111"]);
    } finally {
      clock.mockRestore();
    }
  });
});
