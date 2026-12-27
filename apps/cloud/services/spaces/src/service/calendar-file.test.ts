import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  everyKindOfEntry,
  type FixtureEvent,
  feedEvent,
  feedItem,
  feedText,
  invitationText,
  readEvents,
  spacesEvents,
} from "./calendar-file.test-fixture";
import { buildCalendarResponse, parseCalendarInvitation } from "./calendar-invitations";

beforeEach(() => setSystemTime(new Date("2026-10-24T12:00:00Z")));
afterEach(() => setSystemTime());

const BERLIN = "Europe/Berlin";

/** The lines of one property in the events of a file, whole, with folded lines put together. */
const lines = (file: string, ...names: string[]): string[] =>
  file
    .replace(/\r\n /gu, "")
    .replace(/BEGIN:VTIMEZONE.*END:VTIMEZONE\r\n/su, "")
    .split("\r\n")
    .filter((line) => names.some((name) => line.startsWith(`${name}:`) || line.startsWith(`${name};`)));

const times = (file: string) => lines(file, "DTSTART", "DTEND", "RRULE", "EXDATE", "RECURRENCE-ID");

const weekly: FixtureEvent = { startsAt: "2026-10-05T07:00:00Z", endsAt: "2026-10-05T08:00:00Z", rrule: "FREQ=WEEKLY" };
const allDay: FixtureEvent = { startsAt: "2027-01-04T23:00:00Z", endsAt: "2027-01-05T22:59:59.999Z", allDay: true };

describe("the subscribed calendar", () => {
  test("shows the clock of the installation and its days", async () => {
    const file = await feedText(BERLIN, everyKindOfEntry());
    expect(times(file)).toEqual([
      "DTSTART;TZID=Europe/Berlin:20260601T090000",
      "DTEND;TZID=Europe/Berlin:20260601T100000",
      "DTSTART;TZID=Europe/Berlin:20270104T090000",
      "DTEND;TZID=Europe/Berlin:20270104T100000",
      "DTSTART;VALUE=DATE:20270105",
      "DTEND;VALUE=DATE:20270106",
      "DTSTART;VALUE=DATE:20260706",
      "DTEND;VALUE=DATE:20260709",
      "DTSTART;VALUE=DATE:20261024",
      "DTEND;VALUE=DATE:20261025",
      "DTSTART;VALUE=DATE:20270210",
      "DTEND;VALUE=DATE:20270211",
      "DTSTART;TZID=Europe/Berlin:20260601T090000",
      "DTEND;TZID=Europe/Berlin:20260601T100000",
      "RRULE:FREQ=WEEKLY;UNTIL=20270630T215959Z;BYDAY=MO,WE",
      "EXDATE;TZID=Europe/Berlin:20260608T090000,20261102T090000",
      "DTSTART;TZID=Europe/Berlin:20261109T110000",
      "DTEND;TZID=Europe/Berlin:20261109T120000",
      "RECURRENCE-ID;TZID=Europe/Berlin:20261109T090000",
      "DTSTART;VALUE=DATE:20260602",
      "DTEND;VALUE=DATE:20260603",
      "RRULE:FREQ=WEEKLY;UNTIL=20270630",
      "EXDATE;VALUE=DATE:20260616,20261103",
      "DTSTART;VALUE=DATE:20261112",
      "DTEND;VALUE=DATE:20261113",
      "RECURRENCE-ID;VALUE=DATE:20261110",
    ]);
  });

  test("does not say when an entry was changed, so a calendar program takes corrected times", async () => {
    const file = await feedText(BERLIN, everyKindOfEntry());
    expect(file).not.toContain("LAST-MODIFIED");
    expect(new Set(lines(file, "DTSTAMP", "CREATED", "SEQUENCE"))).toEqual(
      new Set(["DTSTAMP:20261024T120000Z", "CREATED:20260601T080000Z", "SEQUENCE:0"]),
    );
  });

  test("leaves out a series without any event and one with a rule Spaces cannot read", async () => {
    const file = await feedText(BERLIN, [
      feedEvent("empty", { ...weekly, rrule: "FREQ=WEEKLY;UNTIL=20261001T000000Z" }),
      feedEvent("broken", { ...weekly, rrule: "FREQ=SOMETIMES" }),
      feedEvent("kept", weekly),
    ]);
    expect(lines(file, "UID")).toEqual(["UID:kept@spaces.cloud"]);
  });
});

test("neither file depends on the time zone of the server process", () => {
  const run = (processZone: string) => {
    const result = spawnSync(
      process.execPath,
      [
        "--no-env-file",
        "-e",
        `import * as fixture from ${JSON.stringify(new URL("./calendar-file.test-fixture.ts", import.meta.url).pathname)};
        const event = ${JSON.stringify({ ...weekly, exdate: ["2026-11-02T08:00:00Z"] })};
        const files = [
          await fixture.feedText(${JSON.stringify(BERLIN)}, fixture.everyKindOfEntry()),
          fixture.invitationText(${JSON.stringify(BERLIN)}, event),
          fixture.invitationText(${JSON.stringify(BERLIN)}, ${JSON.stringify(allDay)}),
        ];
        console.log(JSON.stringify({ zone: new Date(2026, 6, 1).getTimezoneOffset(), files }));
        process.exit(0);`,
      ],
      { env: { ...process.env, TZ: processZone }, encoding: "utf8", timeout: 30_000 },
    );
    expect(result.stderr).toBe("");
    const { zone, files } = JSON.parse(result.stdout.trim()) as { zone: number; files: string[] };
    return { zone, files: files.map((file) => file.replace(/^DTSTAMP:.*\r\n/gmu, "")) };
  };
  const [utc, berlin, newYork] = ["UTC", BERLIN, "America/New_York"].map(run);
  expect([utc!.zone, berlin!.zone, newYork!.zone]).toEqual([0, -120, 240]);
  expect(utc!.files[0]).toContain("DTSTART;TZID=Europe/Berlin:20260601T090000\r\n");
  expect(berlin!.files).toEqual(utc!.files);
  expect(newYork!.files).toEqual(utc!.files);
}, 60_000);

describe("an invitation", () => {
  test("keeps a series at its time after both clock changes", () => {
    const file = invitationText(BERLIN, weekly);
    expect(times(file)).toEqual([
      "DTSTART;TZID=Europe/Berlin:20261005T090000",
      "DTEND;TZID=Europe/Berlin:20261005T100000",
      "RRULE:FREQ=WEEKLY",
    ]);
    const starts = readEvents(file, "2026-10-19", "2027-04-06").map((event) => event.slice(0, 16));
    expect(starts.slice(0, 2)).toEqual(["2026-10-19T07:00", "2026-10-26T08:00"]);
    expect(starts.slice(-3)).toEqual(["2027-03-22T08:00", "2027-03-29T07:00", "2027-04-05T07:00"]);
  });

  test("names the weekday of the installation for an early event", () => {
    // Tuesday 00:30 in Berlin is Monday in UTC.
    const early = { startsAt: "2026-10-05T22:30:00Z", endsAt: "2026-10-05T23:30:00Z", rrule: "FREQ=WEEKLY;BYDAY=TU" };
    const file = invitationText(BERLIN, early);
    expect(times(file)).toEqual([
      "DTSTART;TZID=Europe/Berlin:20261006T003000",
      "DTEND;TZID=Europe/Berlin:20261006T013000",
      "RRULE:FREQ=WEEKLY;BYDAY=TU",
    ]);
    expect(readEvents(file, "2026-10-01", "2026-11-04")).toEqual(spacesEvents(BERLIN, early, "2026-10-01", "2026-11-04"));
  });

  // An earlier version refuses to import a rule with any other part, so none may be added here.
  test.each([
    ["FREQ=DAILY;COUNT=5", "FREQ=DAILY;COUNT=5"],
    ["FREQ=WEEKLY", "FREQ=WEEKLY"],
    ["FREQ=WEEKLY;BYDAY=SU,MO,WE", "FREQ=WEEKLY;BYDAY=SU,MO,WE"],
    ["FREQ=WEEKLY;BYDAY=MO;UNTIL=20270630T215959Z", "FREQ=WEEKLY;UNTIL=20270630T215959Z;BYDAY=MO"],
    ["FREQ=MONTHLY;COUNT=3", "FREQ=MONTHLY;COUNT=3"],
    ["FREQ=YEARLY", "FREQ=YEARLY"],
    ["FREQ=WEEKLY;INTERVAL=2", "FREQ=WEEKLY;INTERVAL=2"],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SA", "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SA"],
    // Only here the first day of the week changes the dates.
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO", "FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO;WKST=SU"],
  ])("writes the rule %s as %s", (rrule, written) => {
    expect(lines(invitationText(BERLIN, { ...weekly, rrule }), "RRULE")).toEqual([`RRULE:${written}`]);
  });

  test("shows every set of weekdays in every second week as Spaces does", () => {
    const names = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
    for (let set = 1; set < 128; set += 1) {
      const byDay = names.filter((_, day) => set & (1 << day)).join(",");
      const event = { ...weekly, rrule: `FREQ=WEEKLY;INTERVAL=2;BYDAY=${byDay};COUNT=20` };
      const events = readEvents(invitationText(BERLIN, event), "2026-10-01", "2028");
      expect({ byDay, events }).toEqual({ byDay, events: spacesEvents(BERLIN, event, "2026-10-01", "2028") });
    }
  });

  test("names the days of an all-day event as Spaces shows them", () => {
    expect(times(invitationText(BERLIN, allDay))).toEqual(["DTSTART;VALUE=DATE:20270105", "DTEND;VALUE=DATE:20270106"]);
    const threeDays = { startsAt: "2026-07-05T22:00:00Z", endsAt: "2026-07-08T21:59:59.999Z", allDay: true };
    expect(times(invitationText(BERLIN, threeDays))).toEqual(["DTSTART;VALUE=DATE:20260706", "DTEND;VALUE=DATE:20260709"]);
    // An imported event can end at midnight instead of just before it.
    expect(times(invitationText(BERLIN, { ...allDay, endsAt: "2027-01-05T23:00:00Z" }))).toEqual([
      "DTSTART;VALUE=DATE:20270105",
      "DTEND;VALUE=DATE:20270106",
    ]);
  });

  test("leaves out the deleted dates of a series", () => {
    const file = invitationText(BERLIN, { ...weekly, exdate: ["2026-10-19T07:00:00Z", "2026-10-26T08:00:00Z"] });
    expect(times(file)).toContain("EXDATE;TZID=Europe/Berlin:20261019T090000,20261026T090000");
    expect(readEvents(file, "2026-10-12", "2026-11-03").map((event) => event.slice(0, 10))).toEqual(["2026-10-12", "2026-11-02"]);
    const days = invitationText(BERLIN, { ...allDay, rrule: "FREQ=DAILY;COUNT=3", exdate: ["2027-01-05T23:00:00Z"] });
    expect(times(days)).toContain("EXDATE;VALUE=DATE:20270106");
    expect(readEvents(days, "2027", "2028")).toEqual(["2027-01-05/2027-01-06", "2027-01-07/2027-01-08"]);
  });

  test("a cancellation names the same event at the same times", () => {
    const event = { ...weekly, exdate: ["2026-10-19T07:00:00Z"] };
    const [request, cancel] = [invitationText(BERLIN, event), invitationText(BERLIN, event, { method: "cancel" })];
    expect(lines(cancel, "METHOD", "STATUS")).toEqual(["METHOD:CANCEL", "STATUS:CANCELLED"]);
    expect(times(cancel)).toEqual(times(request));
    expect(lines(cancel, "UID", "SEQUENCE")).toEqual(["UID:event1@spaces.cloud", "SEQUENCE:2"]);
  });

  test("names the person who invites and the people invited", () => {
    const attendees = [{ name: 'Sam "Bear" O^Neil; Planning: Team, Ltd.', address: "sam@example.com" }];
    expect(parseCalendarInvitation(invitationText(BERLIN, weekly, { attendees }))).toMatchObject({ ok: true, data: { attendees } });
    const file = invitationText(BERLIN, weekly);
    expect(lines(file, "ORGANIZER", "ATTENDEE")).toEqual([
      "ORGANIZER;CN=Alex:mailto:alex@example.com",
      "ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Sam:mailto:sam@example.com",
    ]);
  });
});

describe("an answer to an invitation", () => {
  const answer = (...event: string[]) => {
    const calendar = ["BEGIN:VCALENDAR", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:visit@example.com", ...event];
    const result = buildCalendarResponse({
      mailboxId: "mail01",
      messageId: "msg001",
      calendar: [...calendar, "ORGANIZER:mailto:alex@example.com", "END:VEVENT", "END:VCALENDAR"].join("\r\n"),
      attendee: { name: "Sam", address: "sam@example.com" },
      participationStatus: "accepted",
    });
    if (!result.ok) throw new Error(result.error.message);
    return times(result.data.calendar);
  };

  test("names the days of an all-day event as days", () => {
    expect(answer("DTSTART;VALUE=DATE:20260803", "DTEND;VALUE=DATE:20260805")).toEqual([
      "DTSTART;VALUE=DATE:20260803",
      "DTEND;VALUE=DATE:20260805",
    ]);
  });

  test("names the first event of a series", () => {
    expect(
      answer("DTSTART;TZID=Europe/Berlin:20260803T003000", "DTEND;TZID=Europe/Berlin:20260803T013000", "RRULE:FREQ=WEEKLY;BYDAY=MO"),
    ).toEqual(["DTSTART:20260802T223000Z", "DTEND:20260802T233000Z"]);
  });
});

// A calendar program has to find the events that Spaces calculates, over a year with both clock changes.
describe.each([BERLIN, "America/New_York", "Australia/Sydney", "UTC"])("read back in %s", (timeZone) => {
  const [from, to] = ["2026-08-30", "2027-10-01"];
  const local = (date: string, time: string) =>
    Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(timeZone).toInstant().toString();
  const at = (date: string, start: string, end: string, more: Partial<FixtureEvent> = {}): FixtureEvent => ({
    startsAt: local(date, start),
    endsAt: local(date, end),
    ...more,
  });
  const day = (date: string, more: Partial<FixtureEvent> = {}): FixtureEvent => ({
    startsAt: local(date, "00:00"),
    endsAt: local(date, "23:59:59.999"),
    allDay: true,
    ...more,
  });

  const cases: Record<string, FixtureEvent> = {
    "a single event in winter": at("2027-01-04", "09:00", "10:00"),
    "a single event in summer": at("2027-06-01", "09:00", "10:00"),
    "every day": at("2026-09-01", "09:00", "10:00", { rrule: "FREQ=DAILY" }),
    "every week at an early hour": at("2026-09-01", "00:30", "01:15", { rrule: "FREQ=WEEKLY;BYDAY=TU" }),
    "every week at a late hour": at("2026-09-01", "23:30", "23:45", { rrule: "FREQ=WEEKLY;BYDAY=TU,SA" }),
    "every second week over the end of a week": at("2026-09-07", "09:00", "10:00", { rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU" }),
    "a start that is not one of its dates": at("2026-09-01", "09:00", "10:00", { rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=40" }),
    "a series that began years ago": at("2005-01-03", "09:00", "10:00", { rrule: "FREQ=WEEKLY;INTERVAL=2" }),
    "a series whose start stands elsewhere": at("2026-09-08", "09:00", "10:30", {
      rrule: "FREQ=WEEKLY",
      dtstart: local("2026-09-01", "09:00"),
    }),
    "every month": at("2026-09-28", "18:00", "20:00", { rrule: "FREQ=MONTHLY" }),
    "every year": at("2026-11-15", "18:00", "20:00", { rrule: "FREQ=YEARLY" }),
    "an end at the time of the last event": at("2026-09-01", "09:00", "10:00", {
      rrule: `FREQ=DAILY;UNTIL=${local("2027-04-10", "09:00").replace(/[-:]/gu, "")}`,
    }),
    "an end just before an event": at("2026-09-01", "09:00", "10:00", {
      rrule: `FREQ=DAILY;UNTIL=${local("2027-04-10", "08:59:59").replace(/[-:]/gu, "")}`,
    }),
    "an end on a day": at("2026-09-01", "23:30", "23:45", { rrule: "FREQ=DAILY;UNTIL=20270410" }),
    "deleted dates on both sides of the clock changes": at("2026-09-01", "09:00", "10:00", {
      rrule: "FREQ=DAILY",
      exdate: ["2026-09-02", "2026-10-26", "2026-11-02", "2027-03-15", "2027-03-29", "2027-04-05"].map((date) => local(date, "09:00")),
    }),
    "one whole day": day("2027-01-05"),
    "whole days every week": day("2026-09-01", {
      rrule: "FREQ=WEEKLY;BYDAY=SU,TU",
      exdate: ["2026-10-25", "2026-11-01", "2027-03-28"].map((date) => local(date, "00:00")),
    }),
    "whole days until a day": day("2026-09-01", {
      rrule: `FREQ=DAILY;UNTIL=${local("2027-04-10", "23:59:59").replace(/[-:]/gu, "")}`,
    }),
    "whole days until the start of the last one": day("2026-09-01", {
      rrule: `FREQ=DAILY;UNTIL=${local("2027-04-10", "00:00").replace(/[-:]/gu, "")}`,
    }),
    "whole days with an end written as a date": day("2026-09-01", { rrule: "FREQ=DAILY;UNTIL=20270410" }),
  };

  test.each(Object.entries(cases))("%s", async (_name, event) => {
    const expected = spacesEvents(timeZone, event, from, to);
    expect(expected.length).toBeGreaterThan(0);
    expect(readEvents(await feedText(timeZone, [feedEvent("event1", event)]), from, to)).toEqual(expected);
    const invitation = invitationText(timeZone, event);
    expect(readEvents(invitation, from, to)).toEqual(expected);

    // A guest who uses Cloud gets the same events. The import does not read deleted dates, and keeps days in UTC.
    const imported = parseCalendarInvitation(invitation);
    if (!imported.ok) throw new Error(imported.error.message);
    const read = { ...imported.data, rrule: imported.data.recurrenceRule ?? undefined };
    expect(spacesEvents(read.allDay ? "UTC" : timeZone, read, from, to)).toEqual(
      spacesEvents(timeZone, { ...event, exdate: undefined }, from, to),
    );
  });

  test("a changed event takes the place of the original one", async () => {
    const series = at("2026-09-01", "09:00", "10:00", { rrule: "FREQ=DAILY" });
    const days = day("2026-09-01", { rrule: "FREQ=DAILY" });
    const change = (shortId: string, allDaySeries: boolean, date: string, time: string, moved: FixtureEvent) =>
      feedEvent(`${shortId}x`, moved, {
        recurringEventId: shortId,
        recurringEventShortId: shortId,
        recurringEventAllDay: allDaySeries,
        recurrenceId: new Date(local(date, time)),
      });
    const file = await feedText(timeZone, [
      feedEvent("series", series),
      change("series", false, "2026-11-03", "09:00", at("2026-11-04", "15:00", "16:00")),
      feedEvent("days", days),
      // The changed event has a time although its series is all day.
      change("days", true, "2026-11-10", "00:00", at("2026-11-10", "15:00", "16:00")),
    ]);
    const without = (event: FixtureEvent, date: string, time: string) =>
      spacesEvents(timeZone, { ...event, exdate: [local(date, time)] }, from, to);
    const moved = [at("2026-11-04", "15:00", "16:00"), at("2026-11-10", "15:00", "16:00")].flatMap((event) =>
      spacesEvents(timeZone, event, from, to),
    );
    expect(readEvents(file, from, to)).toEqual(
      [...without(series, "2026-11-03", "09:00"), ...without(days, "2026-11-10", "00:00"), ...moved].sort(),
    );
  });
});

describe("the definition of the time zone", () => {
  test("names yearly rules from the first event on", async () => {
    const file = await feedText(BERLIN, [feedEvent("event1", weekly)]);
    expect(file.match(/BEGIN:VTIMEZONE.*END:VTIMEZONE/su)?.[0].split("\r\n")).toEqual([
      "BEGIN:VTIMEZONE",
      "TZID:Europe/Berlin",
      "BEGIN:DAYLIGHT",
      "DTSTART:20260329T020000",
      "TZOFFSETFROM:+0100",
      "TZOFFSETTO:+0200",
      "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
      "END:DAYLIGHT",
      "BEGIN:STANDARD",
      "DTSTART:20261025T030000",
      "TZOFFSETFROM:+0200",
      "TZOFFSETTO:+0100",
      "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
      "END:STANDARD",
      "END:VTIMEZONE",
    ]);
  });

  test("is left out where no time needs it", async () => {
    expect(await feedText(BERLIN, [feedItem("event1", { deadlineDate: "2026-10-24" })])).not.toContain("VTIMEZONE");
    expect(await feedText("UTC", [feedEvent("event1", weekly)])).not.toContain("TZID=");
  });

  // Zones without clock changes, with new rules since the start of the series, and with changes that follow no yearly rule.
  test.each([
    "Asia/Kolkata",
    "America/New_York",
    "Europe/Moscow",
    "America/Sao_Paulo",
    "Asia/Tehran",
    "Africa/Casablanca",
    "Africa/Cairo",
    "America/Santiago",
    "Asia/Jerusalem",
    "Australia/Lord_Howe",
  ])("covers a series without an end that began in 1995 in %s", async (timeZone) => {
    const started = Temporal.PlainDateTime.from("1995-01-02T12:00").toZonedDateTime(timeZone).epochMilliseconds;
    const event = {
      startsAt: new Date(started).toISOString(),
      endsAt: new Date(started + 3_600_000).toISOString(),
      rrule: "FREQ=WEEKLY;BYDAY=MO,TH",
    };
    const file = await feedText(timeZone, [feedEvent("event1", event)]);
    expect(readEvents(file, "1995", "2045")).toEqual(spacesEvents(timeZone, event, "1995", "2045"));
  });
});

test("the hour that a clock change repeats keeps both of its times apart", async () => {
  // 02:30 in Berlin, first in summer and then in winter time.
  const [first, second] = ["2026-10-25T00:30:00Z", "2026-10-25T01:30:00Z"];
  const file = await feedText(BERLIN, [feedEvent("event1", { startsAt: first, endsAt: second })]);
  expect(times(file)).toEqual(["DTSTART:20261025T003000Z", "DTEND:20261025T013000Z"]);
});
