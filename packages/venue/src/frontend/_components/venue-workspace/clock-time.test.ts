import { describe, expect, test } from "bun:test";
import { readClockTime } from "./clock-time";

describe("readClockTime", () => {
  test("reads the forms people type a time in", () => {
    for (const [typed, value] of [
      ["9", "09:00"],
      ["09", "09:00"],
      ["930", "09:30"],
      ["0930", "09:30"],
      ["9:5", "09:05"],
      ["9.30", "09:30"],
      ["9h30", "09:30"],
      [" 18:00 ", "18:00"],
      ["0", "00:00"],
    ] as const) {
      expect(readClockTime(typed)).toEqual({ kind: "time", value });
    }
  });

  test("24:00 ends a day: an end takes it, a start does not", () => {
    expect(readClockTime("24", { end: true })).toEqual({ kind: "time", value: "24:00" });
    expect(readClockTime("2400", { end: true })).toEqual({ kind: "time", value: "24:00" });
    expect(readClockTime("24")).toEqual({ kind: "dayEnd" });
  });

  test("says what is empty or no time", () => {
    expect(readClockTime("  ")).toEqual({ kind: "empty" });
    for (const typed of ["24:01", "25", "9:60", "abc", "12:30:00", "123456"]) {
      expect(readClockTime(typed, { end: true })).toEqual({ kind: "unreadable" });
    }
  });
});
