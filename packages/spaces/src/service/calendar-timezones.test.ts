import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { calendarDateInTimeZone } from "./calendar-timezones";

const exchangeInvitation = readFileSync(
  new URL("../../../../scripts/fixtures/exchange-invitation.ics", import.meta.url),
  "utf8",
).replaceAll("\n", "\r\n");

test("maps common Windows zones through CLDR with winter and summer offsets", () => {
  for (const [zone, winter, summer] of [
    ["W. Europe Standard Time", "08:00", "07:00"],
    ["Romance Standard Time", "08:00", "07:00"],
    ["GMT Standard Time", "09:00", "08:00"],
    ["Eastern Standard Time", "14:00", "13:00"],
    ["Pacific Standard Time", "17:00", "16:00"],
  ] as const) {
    expect(calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, "").toISOString()).toBe(`2026-12-10T${winter}:00.000Z`);
    expect(calendarDateInTimeZone(Date.UTC(2026, 7, 10, 9), zone, "").toISOString()).toBe(`2026-08-10T${summer}:00.000Z`);
  }
});

test("uses an unknown TZID's VTIMEZONE transitions without leaking between invitations", () => {
  const zone = "Custom Partner Time";
  const calendar = exchangeInvitation.replaceAll("W. Europe Standard Time", zone);
  expect(calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, calendar).toISOString()).toBe("2026-12-10T08:00:00.000Z");
  expect(calendarDateInTimeZone(Date.UTC(2026, 7, 10, 9), zone, calendar).toISOString()).toBe("2026-08-10T07:00:00.000Z");
  const otherCalendar = calendar.replaceAll("+0100", "+0300").replaceAll("+0200", "+0400");
  expect(calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, otherCalendar).toISOString()).toBe("2026-12-10T06:00:00.000Z");
  expect(calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, calendar).toISOString()).toBe("2026-12-10T08:00:00.000Z");
  expect(() => calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, "BEGIN:VCALENDAR\r\nEND:VCALENDAR")).toThrow(
    `Unsupported calendar time zone: ${zone}`,
  );
});

test("bounds custom time zone expansion and rejects incomplete definitions", () => {
  const zone = "Custom Partner Time";
  const calendar = exchangeInvitation.replaceAll("W. Europe Standard Time", zone);
  const dense = calendar.replaceAll(/RRULE:[^\r\n]+/gu, "RRULE:FREQ=SECONDLY");
  expect(() => calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, dense)).toThrow("Calendar time zone recurrence is too complex");
  const incomplete = calendar.replaceAll(/TZOFFSETTO:[^\r\n]+\r?\n/gu, "");
  expect(() => calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, incomplete)).toThrow("Calendar time zone definition is invalid");
});

test("honors every onset in a custom time zone's multi-value RDATEs", () => {
  const zone = "Custom Partner Time";
  const calendar = exchangeInvitation
    .replaceAll("W. Europe Standard Time", zone)
    .replace("RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10", "RDATE:20251026T030000,20261025T030000")
    .replace("RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3", "RDATE:20250330T020000,20260329T020000");
  expect(calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, calendar).toISOString()).toBe("2026-12-10T08:00:00.000Z");
  expect(calendarDateInTimeZone(Date.UTC(2026, 7, 10, 9), zone, calendar).toISOString()).toBe("2026-08-10T07:00:00.000Z");
});
