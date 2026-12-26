import { describe, expect, test } from "bun:test";
import { calendarEntriesSource } from "../workspace/calendar-query";
import { copyCalendarPlace, readCalendarPlace, writeCalendarPlace } from "./place";

const berlin = { timeZone: "Europe/Berlin", locale: "de" };
const at = (query: string) => new URL(`https://cloud.test/app/spaces/Space1?${query}`);

describe("where the calendar stands, in its address", () => {
  test("old links with a view and a day open there", () => {
    expect(readCalendarPlace(at("view=calendar&cv=week&cd=2026-10-25"), {}, berlin)).toEqual({ step: "week", date: "2026-10-25" });
    expect(readCalendarPlace(at("view=calendar&cv=timeline&cd=2026-10-25"), {}, berlin).step).toBe("month");
  });

  test("an address without a step opens the one the Space was left in, and this device's hours", () => {
    expect(readCalendarPlace(at("view=calendar&cd=2026-10-25"), { step: "3weeks", hourHeight: 72 }, berlin)).toEqual({
      step: "3weeks",
      date: "2026-10-25",
      hourHeight: 72,
    });
  });

  test("comes back exactly as it was written, across the day the clocks change", () => {
    for (const place of [
      { step: "month", date: "2026-10-25", from: "2026-10-19" },
      { step: "day", date: "2027-03-28", minute: 0 },
      { step: "week", date: "2026-10-25", from: "2026-10-21", minute: 615 },
    ] as const) {
      const url = at("view=calendar&ctype=event&cf=2020-01-06&ct=30&item=Item01");
      writeCalendarPlace(url, place);
      expect(readCalendarPlace(url, {}, berlin)).toEqual(place);
      expect(url.searchParams.get("ctype")).toBe("event");
      expect(url.searchParams.get("item")).toBe("Item01");
    }
  });

  test.each(["cf=2026-02-31", "cf=yesterday", "cf=", "ct=1440", "ct=-5", "ct=9e9", "ct="])("leaves out a malformed %s", (query) => {
    expect(readCalendarPlace(at(`cv=week&cd=2026-10-25&${query}`), {}, berlin)).toEqual({ step: "week", date: "2026-10-25" });
  });

  test("an address takes over the place of another and keeps its filter", () => {
    const target = at("view=calendar&ctype=task&cv=day&cd=2026-01-01&ct=60");
    copyCalendarPlace(at("cv=month&cd=2026-10-25&cf=2026-10-05&ctype=event"), target);
    expect(target.search).toBe("?view=calendar&ctype=task&cv=month&cd=2026-10-25&cf=2026-10-05");
  });

  test("where the calendar stands changes nothing about the entries it needs", () => {
    const plain = "/app/spaces/Space1?view=calendar&cv=week&cd=2026-10-25&ctype=task";
    expect(calendarEntriesSource(`${plain}&cf=2026-10-21&ct=600`)).toBe(calendarEntriesSource(plain));
    expect(calendarEntriesSource("/app/spaces/Space1?cv=day&cd=2027-01-01&ctype=task")).toBe(calendarEntriesSource(plain));
    expect(calendarEntriesSource(plain.replace("task", "event"))).not.toBe(calendarEntriesSource(plain));
  });
});
