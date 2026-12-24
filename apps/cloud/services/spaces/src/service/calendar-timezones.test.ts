import { expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import ICAL from "ical.js";
import { calendarDateInTimeZone } from "./calendar-timezones";
import { MAX_OCCURRENCE_LOOKUP_STEPS } from "./recurrence";

const exchangeInvitation = readFileSync(
  new URL("../../../../../../scripts/fixtures/exchange-invitation.ics", import.meta.url),
  "utf8",
).replaceAll("\n", "\r\n");

test("time zone rules accept only yearly observances", () => {
  const zone = "Custom Partner Time";
  const calendar = exchangeInvitation
    .replaceAll("W. Europe Standard Time", zone)
    .replaceAll(/RRULE:[^\r\n]+/gu, "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30");
  const result = spawnSync(
    process.execPath,
    [
      "--no-env-file",
      "-e",
      `import { calendarDateInTimeZone } from ${JSON.stringify(new URL("./calendar-timezones.ts", import.meta.url).pathname)};
      try {
        calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), ${JSON.stringify(zone)}, await Bun.stdin.text());
        process.exit(1);
      } catch (error) {
        console.log(error instanceof Error ? error.message : String(error));
      }`,
    ],
    { input: calendar, encoding: "utf8", timeout: 2_000, killSignal: "SIGKILL" },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe("Calendar time zone definition is invalid");
}, 5_000);

test("uses only standard and daylight observances", () => {
  const zone = "Custom Partner Time";
  for (const name of ["X-OBSERVANCE", "VALARM"]) {
    const extra = [
      `BEGIN:${name}`,
      "DTSTART:16010101T030000",
      "TZOFFSETFROM:+0200",
      "TZOFFSETTO:+0100",
      "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30",
      `END:${name}`,
    ].join("\r\n");
    const calendar = exchangeInvitation.replaceAll("W. Europe Standard Time", zone).replace("END:VTIMEZONE", `${extra}\r\nEND:VTIMEZONE`);
    const result = spawnSync(
      process.execPath,
      [
        "--no-env-file",
        "-e",
        `import { calendarDateInTimeZone } from ${JSON.stringify(new URL("./calendar-timezones.ts", import.meta.url).pathname)};
        console.log(calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), ${JSON.stringify(zone)}, await Bun.stdin.text()).toISOString());`,
      ],
      { input: calendar, encoding: "utf8", timeout: 2_000, killSignal: "SIGKILL" },
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("2026-12-10T08:00:00.000Z");
  }
}, 5_000);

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
  const dense = calendar.replaceAll(
    /RRULE:[^\r\n]+/gu,
    `RDATE:${Array.from({ length: MAX_OCCURRENCE_LOOKUP_STEPS + 1 }, () => "20261025T030000").join(",")}`,
  );
  expect(() => calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, dense)).toThrow("Calendar time zone recurrence is too complex");
  const incomplete = calendar.replaceAll(/TZOFFSETTO:[^\r\n]+\r?\n/gu, "");
  expect(() => calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, incomplete)).toThrow("Calendar time zone definition is invalid");
});

test("rejects unsupported observance frequencies and rule parts", () => {
  const zone = "Custom Partner Time";
  const calendar = exchangeInvitation.replaceAll("W. Europe Standard Time", zone);
  for (const rule of [
    "FREQ=SECONDLY",
    "FREQ=MINUTELY",
    "FREQ=HOURLY",
    "FREQ=DAILY",
    "FREQ=WEEKLY",
    "FREQ=MONTHLY",
    "FREQ=YEARLY;BYHOUR=2",
    "FREQ=YEARLY;BYMINUTE=0",
    "FREQ=YEARLY;BYSECOND=0",
    "FREQ=YEARLY;BYSETPOS=1",
    "FREQ=YEARLY;BYYEARDAY=1",
    "FREQ=YEARLY;BYWEEKNO=2",
    "FREQ=YEARLY;X-RULE=value",
  ]) {
    expect(() => calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, calendar.replaceAll(/RRULE:[^\r\n]+/gu, `RRULE:${rule}`))).toThrow(
      "Calendar time zone definition is invalid",
    );
  }
});

test("reports invalid custom definitions consistently", () => {
  const zone = "Custom Partner Time";
  const calendar = exchangeInvitation.replaceAll("W. Europe Standard Time", zone);
  for (const invalid of [
    calendar.replace("BEGIN:STANDARD", "not-a-property\r\nBEGIN:STANDARD"),
    calendar.replaceAll(/RRULE:[^\r\n]+/gu, "RRULE:FREQ=INVALID"),
    calendar.replaceAll(/RRULE:[^\r\n]+/gu, "RRULE:FREQ=YEARLY;BYMONTH=13"),
  ]) {
    expect(() => calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, invalid)).toThrow("Calendar time zone definition is invalid");
  }
}, 5_000);

test("reports time zone iterator errors as invalid definitions", () => {
  const zone = "Custom Partner Time";
  const calendar = exchangeInvitation.replaceAll("W. Europe Standard Time", zone);
  const iterator = spyOn(ICAL.Recur.prototype, "iterator").mockImplementation(() => {
    throw new Error("Fixture iterator detail");
  });
  try {
    expect(() => calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, calendar)).toThrow("Calendar time zone definition is invalid");
  } finally {
    iterator.mockRestore();
  }
});

test("accepts yearly month days, limits, intervals and week starts", () => {
  const zone = "Custom Partner Time";
  const calendar = exchangeInvitation
    .replaceAll("W. Europe Standard Time", zone)
    .replace("BYDAY=-1SU;BYMONTH=10", "BYMONTHDAY=25;BYMONTH=10;INTERVAL=1;COUNT=1000;WKST=MO")
    .replace("BYDAY=-1SU;BYMONTH=3", "BYMONTHDAY=29;BYMONTH=3;INTERVAL=1;UNTIL=20300331T010000Z");
  expect(calendarDateInTimeZone(Date.UTC(2026, 11, 10, 9), zone, calendar).toISOString()).toBe("2026-12-10T08:00:00.000Z");
  expect(calendarDateInTimeZone(Date.UTC(2026, 7, 10, 9), zone, calendar).toISOString()).toBe("2026-08-10T07:00:00.000Z");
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
