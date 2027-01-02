import { describe, expect, test } from "bun:test";
import { type ColorFill, createColorEdit, sameFill } from "./color-edit";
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
  type Answers = "at once" | "late" | "another" | "never";
  const begun: ColorFill = { color: "#111111", gradient: { to: "#444444", angle: 90 } };
  /** A picker and its application. `expected` follows the rule by itself: the one current colour after each event. */
  const start = (answers: Answers = "at once") => {
    let value = begun;
    let own: ColorFill | undefined;
    let over: (() => void) | undefined;
    let expected = begun;
    /** `settled`: the application had passed back all it was told when it began. */
    let action: { start: ColorFill; told: boolean; settled: boolean } | undefined;
    let told: string[] = [];
    let saved: ColorFill[] = [];
    const waiting: (() => void)[] = [];
    const pass = (next: ColorFill) => {
      if (sameFill(next, value)) return;
      value = next;
      if (!action) expected = next;
      edit.arrived(next);
    };
    const edit = createColorEdit({
      value: () => value,
      own: () => own,
      setOwn: (next) => {
        own = next;
      },
      change: (next, parts) => {
        told.push(`${parts.color ? next.color : ""}${parts.gradient ? ` ${next.gradient?.angle}` : ""}`);
        const take = () =>
          pass({ color: parts.color ? next.color : value.color, gradient: parts.gradient ? next.gradient : value.gradient });
        if (answers === "at once") take();
        else if (answers === "late") waiting.push(take);
        else if (answers === "another") pass({ ...next, color: "#abcabc" });
      },
      save: (next) => saved.push(next),
      wait: (run) => {
        over = run;
        return () => {
          over = undefined;
        };
      },
    });
    const close = (to?: ColorFill) => {
      if (action) expected = action.told ? (to ?? expected) : value;
      action = undefined;
    };
    const events = {
      press: () => {
        close();
        edit.press("drag");
        action = { start: expected, told: false, settled: !waiting.length };
      },
      move: (fill: ColorFill) => {
        if (action && !sameFill(fill, expected)) {
          action.told = true;
          expected = fill;
        }
        edit.move(fill);
      },
      end: () => {
        close();
        edit.finish();
      },
      escape: () => {
        close(action?.start);
        edit.escape();
      },
      pass,
      answer: (count = 99) => {
        for (const take of waiting.splice(0, count)) take();
      },
      over: () => {
        if (!over) return;
        expected = value;
        over();
      },
    };
    return {
      ...events,
      edit,
      shown: () => own ?? value,
      expected: () => expected,
      value: () => value,
      acting: () => action,
      heard: () => ({ told: told.splice(0), saved: saved.splice(0).map(({ color }) => color) }),
    };
  };
  const turned = (fill: ColorFill, angle: number): ColorFill => ({ ...fill, gradient: fill.gradient && { ...fill.gradient, angle } });
  const colored = (color: string): ColorFill => ({ ...begun, color });

  test("many steps are saved once at the end, and a way back to the start is no change", () => {
    const { press, move, end, heard } = start();
    press();
    for (const color of ["#222222", "#333333", "#333333"]) move(colored(color));
    end();
    end();
    expect(heard()).toEqual({ told: ["#222222", "#333333"], saved: ["#333333"] });
    press();
    for (const color of ["#444444", "#333333"]) move(colored(color));
    end();
    expect(heard()).toEqual({ told: ["#444444", "#333333"], saved: [] });
  });

  test("a key that is held is one change, another key or a press begins the next", () => {
    const { edit, heard } = start();
    for (const color of ["#222222", "#333333"]) edit.step("hue", colored(color));
    edit.step("area", colored("#444444"));
    edit.once(colored("#555555"));
    expect(heard().saved).toEqual(["#333333", "#444444", "#555555"]);
  });

  test("an application that keeps its own colour: every action starts from the colour that shows", () => {
    const { edit, heard, shown, over, press, move, escape } = start("never");
    edit.once(colored("#222222"));
    edit.once(turned(edit.now(), 91));
    expect([heard().saved, shown()]).toEqual([["#222222", "#222222"], turned(colored("#222222"), 91)]);
    over();
    expect(shown()).toEqual(begun);
    edit.once(turned(edit.now(), 92));
    expect(heard()).toEqual({ told: [" 92"], saved: ["#111111"] });
    over();
    press();
    move(colored("#333333"));
    escape();
    expect([heard(), shown()]).toEqual([{ told: ["#333333", "#111111"], saved: [] }, begun]);
    // the same colour can be asked for again
    for (const _ of [1, 2]) {
      over();
      edit.once(colored("#222222"));
      expect(heard()).toEqual({ told: ["#222222"], saved: ["#222222"] });
    }
  });

  test("an application that is late, and a colour from elsewhere during a press: the colour told last is saved", () => {
    for (const first of [true, false]) {
      const { press, move, end, pass, answer, heard, value, shown } = start("late");
      press();
      move(colored("#a9eb25"));
      pass(colored("#00aa00"));
      if (first) answer();
      expect(shown().color).toBe("#a9eb25");
      end();
      const { told, saved } = heard();
      expect([first, told.at(-1), saved]).toEqual([first, "#a9eb25", ["#a9eb25"]]);
      answer();
      expect([value().color, shown().color]).toEqual(["#a9eb25", "#a9eb25"]);
    }
  });

  test("an application that is late: its answer to one change leaves the next one alone, and its old value can be chosen", () => {
    const { edit, press, move, end, escape, answer, heard, value, shown } = start("late");
    edit.once(colored("#222222"));
    press();
    move(colored("#333333"));
    answer(1);
    expect(shown().color).toBe("#333333");
    end();
    answer();
    expect([heard().saved, value().color]).toEqual([["#222222", "#333333"], "#333333"]);
    edit.once(colored("#444444"));
    edit.once(colored("#333333"));
    answer();
    expect([heard().saved, value().color]).toEqual([["#444444", "#333333"], "#333333"]);
    // Escape returns to the colour the drag began with, which the application has yet to take
    edit.once(colored("#555555"));
    press();
    move(colored("#666666"));
    escape();
    expect(shown().color).toBe("#555555");
    answer();
    expect([heard().saved, value().color]).toEqual([["#555555"], "#555555"]);
  });

  test("a colour from elsewhere during an action is neither shown nor used, and the application ends with what is saved", () => {
    const { edit, press, move, end, escape, pass, heard, value, shown } = start();
    const other: ColorFill = { color: "#00aa00", gradient: { to: "#00bb00", angle: 20 } };
    press();
    move(turned(begun, 91));
    pass(other);
    expect(shown()).toEqual(turned(begun, 91));
    end();
    expect([heard(), value()]).toEqual([{ told: [" 91", "#111111 91"], saved: ["#111111"] }, turned(begun, 91)]);
    // the way back to the start is a change then
    press();
    move(turned(begun, 92));
    pass(other);
    move(turned(begun, 91));
    end();
    expect([heard().saved, value()]).toEqual([["#111111"], turned(begun, 91)]);
    press();
    move(turned(begun, 92));
    pass(other);
    escape();
    expect([heard().saved, value()]).toEqual([[], turned(begun, 91)]);
    // nothing was told: the value of the application shows
    press();
    pass(other);
    expect(shown()).toEqual(turned(begun, 91));
    end();
    expect([heard(), shown()]).toEqual([{ told: [], saved: [] }, other]);
    // a field that is open is an action too, and its text becomes the colour that showed meanwhile
    edit.open();
    pass(begun);
    expect(shown()).toEqual(other);
    edit.once({ ...edit.now(), color: "#777777" });
    expect([heard().saved, value()]).toEqual([["#777777"], { ...other, color: "#777777" }]);
    edit.open();
    pass(begun);
    edit.shut();
    expect([heard(), shown()]).toEqual([{ told: [], saved: [] }, begun]);
  });

  test("any order of events: what shows is where the next action starts and what its end saves", () => {
    const next = numbers(7406);
    const of = (count: number) => Math.floor(next() * count);
    const fill = (): ColorFill => ({
      color: `#${String(1 + of(5)).repeat(6)}`,
      gradient: of(4) ? { to: "#444444", angle: of(3) } : undefined,
    });
    type Picker = ReturnType<typeof start>;
    const event = (): ((picker: Picker) => void) => {
      const [which, given] = [of(12), fill()];
      if (which < 2) return ({ press }) => press();
      if (which < 4) return ({ move }) => move(given);
      // one part alone, from the colour that shows
      if (which < 6) return ({ move, edit }) => move({ ...given, color: edit.now().color });
      if (which < 8) return ({ end }) => end();
      if (which < 9) return ({ escape }) => escape();
      if (which < 10) return ({ pass }) => pass(given);
      return which < 11 ? ({ answer }) => answer(1) : ({ over }) => over();
    };
    const all: Answers[] = ["at once", "late", "another", "never"];
    let ends = 0;
    for (const answers of all)
      for (let round = 0; round < 60; round++) {
        const events = Array.from({ length: 30 }, event);
        for (let length = 1; length <= events.length; length++) {
          const picker = start(answers);
          for (const run of events.slice(0, length)) run(picker);
          const where = [answers, round, length];
          const shown = picker.shown();
          expect([where, shown, picker.edit.now()]).toEqual([where, picker.expected(), picker.expected()]);
          const action = picker.acting();
          picker.heard();
          picker.end();
          const { told, saved } = picker.heard();
          expect([where, saved.length > 1]).toEqual([where, false]);
          if (!action?.told) {
            expect([where, told, saved]).toEqual([where, [], []]);
            continue;
          }
          // no save only where nothing is different from before
          expect([where, saved[0] ?? action.start.color]).toEqual([where, shown.color]);
          if (!saved.length) expect([where, shown]).toEqual([where, action.start]);
          ends++;
          picker.answer();
          if (answers === "at once" || (answers === "late" && action.settled)) expect([where, picker.value()]).toEqual([where, shown]);
        }
      }
    expect(ends).toBeGreaterThan(1000);
  });
});
