import { describe, expect, test } from "bun:test";
import { rowDates } from "./row-dates";

const words = { today: (time: string) => `Heute, ${time}`, yesterday: (time: string) => `Gestern, ${time}` };

describe("the time of an entry in the list", () => {
  const write = rowDates("de", { now: "2026-12-02T15:00:00Z", timeZone: "Europe/Berlin" }, words);

  test("today and yesterday carry the time, older days stand alone", () => {
    expect(write("2026-12-02T08:42:00Z").text).toBe("Heute, 09:42");
    expect(write("2026-12-01T16:05:00Z").text).toBe("Gestern, 17:05");
    expect(write("2026-11-18T10:00:00Z").text).toBe("18. Nov. 2026");
  });

  test("the day is the reader's: late evening in UTC is already the next day in Berlin", () => {
    expect(write("2026-12-01T23:30:00Z").text).toBe("Heute, 00:30");
    expect(write("2026-11-30T23:30:00Z").text).toBe("Gestern, 00:30");
  });

  test("the exact time stays within reach, and a missing one writes nothing", () => {
    expect(write("2026-11-18T10:00:00Z").exact).toContain("11:00");
    expect(write("")).toEqual({ text: "", exact: "" });
  });
});
