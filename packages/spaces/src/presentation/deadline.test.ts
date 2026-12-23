import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { daysUntilDeadline, deadlineDayKey, formatDeadline, formatDueDay, formatEntryTime, isDateOnlyDeadline } from "./deadline";

beforeEach(() => setSystemTime(new Date("2025-10-24T12:00:00Z")));
afterEach(() => setSystemTime());

for (const timeZone of ["America/Los_Angeles", "Europe/Berlin", "Pacific/Kiritimati"]) {
  test.each([
    ["de", "Fr., 24. Okt."],
    ["en", "Fri, Oct 24"],
  ])(`formats a calendar date without shifting it in ${timeZone} (%s)`, (locale, label) => {
    expect(isDateOnlyDeadline("2025-10-24")).toBeTrue();
    expect(deadlineDayKey("2025-10-24", { timeZone, locale })).toBe("2025-10-24");
    expect(formatDeadline("2025-10-24", { timeZone, locale })).toBe(label);
    expect(formatDeadline("2026-10-24", { timeZone, locale })).toContain("2026");
  });
}

test.each([
  ["America/Los_Angeles", "2025-10-23", "Do., 23. Okt., 17:00", "Thu, Oct 23, 17:00"],
  ["Europe/Berlin", "2025-10-24", "Fr., 24. Okt., 02:00", "Fri, Oct 24, 02:00"],
  ["Pacific/Kiritimati", "2025-10-24", "Fr., 24. Okt., 14:00", "Fri, Oct 24, 14:00"],
])("formats timed deadlines in %s", (timeZone, key, de, en) => {
  const deadline = "2025-10-24T00:00:00Z";
  expect(isDateOnlyDeadline(deadline)).toBeFalse();
  expect(deadlineDayKey(deadline, { timeZone })).toBe(key);
  expect(formatDeadline(deadline, { timeZone, locale: "de" })).toBe(de);
  expect(formatDeadline(deadline, { timeZone, locale: "en" })).toBe(en);
});

// A board card names the day a task is due, never its time (design QA 01.12.: "Mon, Nov 30" / "Mo., 30. Nov.").
test.each([
  ["America/Los_Angeles", "Do., 23. Okt.", "Thu, Oct 23"],
  ["Europe/Berlin", "Fr., 24. Okt.", "Fri, Oct 24"],
])("names a timed deadline's day only in %s", (timeZone, de, en) => {
  expect(formatDueDay("2025-10-24T00:00:00Z", { timeZone, locale: "de" })).toBe(de);
  expect(formatDueDay("2025-10-24T00:00:00Z", { timeZone, locale: "en" })).toBe(en);
  expect(formatDueDay("2025-10-24", { timeZone, locale: "en" })).toBe("Fri, Oct 24");
});

test("the days until a deadline change at midnight, not at its minute", () => {
  const deadline = "2026-12-30T10:15:00.000Z";
  const daysAt = (now: string) => daysUntilDeadline(deadline, new Date(now), { timeZone: "Europe/Berlin" });
  expect(["2026-12-22T22:59:00Z", "2026-12-22T23:01:00Z", "2026-12-23T10:14:00Z", "2026-12-23T10:16:00Z"].map(daysAt)).toEqual([
    8, 7, 7, 7,
  ]);
  expect(daysAt("2026-12-23T23:01:00Z")).toBe(6);
  expect(daysUntilDeadline("2026-12-30", new Date("2026-12-31T08:00:00Z"), { timeZone: "Europe/Berlin" })).toBe(-1);
});

test("the current year is the application's year", () => {
  setSystemTime(new Date("2025-12-31T12:00:00Z"));
  expect(formatDeadline("2026-01-01", { locale: "en", timeZone: "Pacific/Kiritimati" })).not.toContain("2026");
  expect(formatDeadline("2026-01-01", { locale: "en", timeZone: "America/Los_Angeles" })).toContain("2026");
});

// An entry with a start says when it runs: today its time span, another day its day and start. A start is not a past
// moment, so it never reads as a relative date ("08:00, 08:00"); a row stays short enough for the phone.
test.each([
  ["today", "2025-10-24T08:00:00Z", "2025-10-24T09:30:00Z", "08:00–09:30"],
  ["today without an end", "2025-10-24T08:00:00Z", null, "08:00"],
  ["today into tomorrow", "2025-10-24T22:00:00Z", "2025-10-25T02:00:00Z", "22:00"],
  ["another day", "2025-10-21T08:00:00Z", "2025-10-21T09:00:00Z", "Tue, Oct 21, 08:00"],
  ["over several days", "2025-10-27T22:00:00Z", "2025-10-28T02:00:00Z", "Mon, Oct 27, 22:00"],
])("formats the time of an entry %s", (_case, startsAt, endsAt, label) => {
  expect(formatEntryTime({ startsAt, endsAt, deadline: null }, { locale: "en", timeZone: "UTC" })).toBe(label);
});

test("an entry without a start shows its deadline, and nothing without either", () => {
  expect(formatEntryTime({ startsAt: null, endsAt: null, deadline: "2025-10-24" }, { locale: "en", timeZone: "UTC" })).toBe("Fri, Oct 24");
  expect(formatEntryTime({ startsAt: null, endsAt: null, deadline: null }, { locale: "en", timeZone: "UTC" })).toBeUndefined();
});
