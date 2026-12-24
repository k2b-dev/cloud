import { describe, expect, test } from "bun:test";
import { dayAndTime, shortWhen } from "./short-when";

describe("shortWhen", () => {
  const berlin = { locale: "de", timeZone: "Europe/Berlin", base: "2026-11-30T09:00:00.000Z" };
  test.each([
    ["2026-11-30T08:59:40.000Z", "jetzt"],
    ["2026-11-30T08:56:00.000Z", "vor 4 Min."],
    ["2026-11-30T07:00:00.000Z", "vor 2 Std."],
    // 23:30 of the day before in Berlin, 22:30 UTC
    ["2026-11-29T22:30:00.000Z", "gestern"],
    ["2026-11-27T10:00:00.000Z", "27. Nov."],
    ["2026-01-02T10:00:00.000Z", "2. Jan."],
    // the first minutes of 2026 in Berlin are still 2025 in UTC
    ["2025-12-31T23:30:00.000Z", "1. Jan."],
    ["2025-11-27T10:00:00.000Z", "27. Nov. 2025"],
  ])("%s reads %s", (at, words) => expect(shortWhen(at, berlin)).toBe(words));

  test("English", () => {
    const context = { locale: "en", timeZone: "UTC", base: "2026-11-30T09:00:00.000Z" };
    expect(shortWhen("2026-11-30T07:00:00.000Z", context)).toBe("2 hr. ago");
    expect(shortWhen("2026-11-27T10:00:00.000Z", context)).toBe("Nov 27");
  });
});

test("dayAndTime names the day and the time in the reader's zone, and the year only in another one", () => {
  const berlin = { locale: "de", timeZone: "Europe/Berlin", base: "2026-11-30T09:00:00.000Z" };
  expect(dayAndTime("2026-11-20T11:00:00.000Z", berlin)).toBe("20. Nov., 12:00");
  // the first minutes of 2026 in Berlin are still 2025 in UTC
  expect(dayAndTime("2025-12-31T23:30:00.000Z", berlin)).toBe("1. Jan., 00:30");
  expect(dayAndTime("2025-11-20T11:00:00.000Z", berlin)).toBe("20. Nov. 2025, 12:00");
  expect(dayAndTime("2026-11-20T11:00:00.000Z", { ...berlin, locale: "en" })).toBe("Nov 20, 12:00");
});
