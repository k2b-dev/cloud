import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import ICAL from "ical.js";
import { createICalContent } from "./ical";
import { expandRecurringEvents } from "./recurrence";

beforeEach(() => setSystemTime(new Date("2026-10-24T12:00:00Z")));
afterEach(() => setSystemTime());

const space = {
  id: "11111111-1111-1111-1111-111111111111",
  short_id: "space1",
  name: "Team Space",
  description: "Shared schedule",
  color: "#3b82f6",
  ical_token: "token",
  created_at: new Date("2026-06-01T08:00:00.000Z"),
  updated_at: new Date("2026-06-01T08:00:00.000Z"),
};

const baseItem = {
  id: "22222222-2222-2222-2222-222222222222",
  shortId: "event1",
  title: "Planning",
  description: "Weekly planning",
  location: "Office",
  url: null,
  startsAt: new Date("2026-06-01T07:00:00.000Z"),
  endsAt: new Date("2026-06-01T08:00:00.000Z"),
  allDay: false,
  deadline: null,
  deadlineDate: null,
  priority: "high" as const,
  recurrenceRrule: null,
  recurrenceDtstart: null,
  recurrenceExdate: [],
  recurringEventId: null,
  recurringEventShortId: null,
  recurringEventAllDay: null,
  recurrenceId: null,
  createdAt: new Date("2026-06-01T08:00:00.000Z"),
  updatedAt: new Date("2026-06-01T08:00:00.000Z"),
};

const unfold = (content: string): string => content.replace(/\r\n[ \t]/g, "");

describe("createICalContent", () => {
  test("uses the provided date timezone", async () => {
    const content = await createICalContent({
      space,
      items: [baseItem],
      baseUrl: "https://cloud.test",
      appName: "Cloud",
      dateConfig: { timeZone: "America/New_York", locale: "en", firstDayOfWeek: 1 },
    });

    expect(content).toContain("X-WR-TIMEZONE:America/New_York");
    expect(content).toContain("DTSTART;TZID=America/New_York:20260601T030000\r\n");
    expect(content).toContain("DTEND;TZID=America/New_York:20260601T040000\r\n");
    expect(unfold(content)).toContain("https://cloud.test/app/spaces/space1?view=calendar&item=event1");
    expect(content).toContain("UID:event1@spaces.cloud");
    expect(content).not.toContain(baseItem.id);
  });

  test("escapes text values and folds long lines", async () => {
    const content = await createICalContent({
      space,
      items: [
        {
          ...baseItem,
          title: 'Comma, semi; back\\slash "quote" äöü and a long title that has to be folded at seventy-five octets',
          description: "Line1\nLine2\r\nLine3; a, b",
          location: "Room 1, Building; A\nFloor 2",
        },
      ],
      baseUrl: "https://cloud.test",
      appName: "Cloud",
      dateConfig: { timeZone: "Europe/Berlin", locale: "en", firstDayOfWeek: 1 },
    });

    expect(content).toContain(
      'SUMMARY:Comma\\, semi\\; back\\\\slash "quote" äöü and a long title that has\r\n  to be folded at seventy-five octets\r\n',
    );
    expect(content).toContain("DESCRIPTION:Line1\\nLine2\\nLine3\\; a\\, b\r\n");
    expect(content).toContain("LOCATION:Room 1\\, Building\\; A\\nFloor 2\r\n");
  });

  test("folds lines by octets and keeps multi-byte characters whole", async () => {
    const content = await createICalContent({
      space,
      items: [{ ...baseItem, title: "€".repeat(25), location: "😀".repeat(20) }],
      baseUrl: "https://cloud.test",
      appName: "Cloud",
      dateConfig: { timeZone: "Europe/Berlin", locale: "en", firstDayOfWeek: 1 },
    });

    expect(content).toContain(`SUMMARY:${"€".repeat(22)}\r\n ${"€".repeat(3)}\r\n`);
    expect(content).toContain(`LOCATION:${"😀".repeat(16)}\r\n ${"😀".repeat(4)}\r\n`);
  });

  test("writes recurring events, exclusions, and occurrence overrides", async () => {
    const content = await createICalContent({
      space,
      items: [
        {
          ...baseItem,
          recurrenceRrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4",
          recurrenceDtstart: baseItem.startsAt,
          recurrenceExdate: [new Date("2026-06-15T07:00:00.000Z")],
        },
        {
          ...baseItem,
          id: "33333333-3333-3333-3333-333333333333",
          shortId: "over01",
          title: "Moved planning",
          startsAt: new Date("2026-06-03T11:00:00.000Z"),
          endsAt: new Date("2026-06-03T12:00:00.000Z"),
          recurrenceRrule: null,
          recurrenceDtstart: null,
          recurrenceExdate: [],
          recurringEventId: baseItem.id,
          recurringEventShortId: baseItem.shortId,
          recurringEventAllDay: false,
          recurrenceId: new Date("2026-06-03T07:00:00.000Z"),
        },
      ],
      baseUrl: "https://cloud.test",
      appName: "Cloud",
      dateConfig: { timeZone: "Europe/Berlin", locale: "en", firstDayOfWeek: 1 },
    });

    expect(content).toContain("RRULE:FREQ=WEEKLY;COUNT=4;INTERVAL=2;BYDAY=MO,WE\r\n");
    expect(content).toContain("EXDATE;TZID=Europe/Berlin:20260615T090000\r\n");
    expect(content).toContain("UID:event1@spaces.cloud");
    expect(content).toContain("RECURRENCE-ID;TZID=Europe/Berlin:20260603T090000\r\n");
    expect(content).toContain("DTSTART;TZID=Europe/Berlin:20260603T130000\r\n");
    expect(content).toContain("SUMMARY:Moved planning");
  });
});

const processTimeZone = process.env.TZ;
afterEach(() => {
  if (processTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = processTimeZone;
});

const zones = ["America/Los_Angeles", "Europe/Berlin", "Pacific/Kiritimati", "Pacific/Pago_Pago"];
// The server process's own zone must not move the date either, so both zones vary.
test.each(zones.flatMap((timeZone) => zones.map((processZone) => [timeZone, processZone])))(
  "exports a calendar date unchanged in %s (process in %s)",
  async (timeZone, processZone) => {
    process.env.TZ = processZone;
    const content = await createICalContent({
      space,
      items: [{ ...baseItem, startsAt: null, endsAt: null, deadlineDate: "2026-10-24" }],
      baseUrl: "https://cloud.test",
      appName: "Cloud",
      dateConfig: { timeZone },
    });
    expect(content).toContain("DTSTART;VALUE=DATE:20261024");
    expect(content).toContain("DTEND;VALUE=DATE:20261025");
  },
);

// "This and the following ones" ends a series on a number of events, which the feed carries as it is.
describe("the number of events of an ended series in the feed", () => {
  const count = async (rrule: string, start: string, options: { exdate?: string[]; changed?: string } = {}) => {
    const startsAt = new Date(start);
    const endsAt = new Date(startsAt.getTime() + 1_800_000);
    const exdate = (options.exdate ?? []).map((value) => new Date(value));
    const master = { ...baseItem, startsAt, endsAt, recurrenceRrule: rrule, recurrenceDtstart: startsAt, recurrenceExdate: exdate };
    const changed = options.changed
      ? [
          {
            ...baseItem,
            id: "changed",
            shortId: "event2",
            startsAt: new Date(options.changed),
            endsAt: new Date(options.changed),
            recurringEventShortId: "event1",
            recurrenceId: new Date(options.changed),
          },
        ]
      : [];
    const feed = await createICalContent({
      space,
      items: [master, ...changed],
      baseUrl: "https://cloud.test",
      appName: "Cloud",
      dateConfig: { timeZone: "UTC" },
    });
    const first = new ICAL.Component(ICAL.parse(feed)).getAllSubcomponents("vevent")[0]!;
    const iterator = new ICAL.Event(first).iterator();
    let inFeed = 0;
    while (inFeed < 100 && iterator.next()) inFeed += 1;
    const inCalendar = expandRecurringEvents({
      events: [{ id: "series", title: "", start: startsAt, end: endsAt, recurrence: { rrule, dtstart: startsAt, exdate } }],
      rangeStart: "2026-01-01T00:00:00Z",
      rangeEnd: "2050-01-01T00:00:00Z",
      dateConfig: { timeZone: "UTC" },
    }).length;
    return { inFeed, inCalendar };
  };

  test.each([
    { name: "daily", rrule: "FREQ=DAILY;COUNT=5", start: "2027-03-01T09:00:00Z" },
    { name: "weekly on several days", rrule: "FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=7", start: "2027-03-01T09:00:00Z" },
    { name: "every second week", rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=6", start: "2027-03-02T09:00:00Z" },
    { name: "monthly on the 31st", rrule: "FREQ=MONTHLY;COUNT=5", start: "2027-01-31T09:00:00Z" },
    { name: "yearly on 29 February", rrule: "FREQ=YEARLY;COUNT=3", start: "2028-02-29T09:00:00Z" },
    { name: "a start that is not one of its dates", rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=4", start: "2027-03-02T09:00:00Z" },
  ])("$name has as many events as the calendar", async ({ rrule, start }) => {
    const { inFeed, inCalendar } = await count(rrule, start);
    expect(inFeed).toBe(inCalendar);
  });

  test("excluded dates count and then go", async () => {
    const result = await count("FREQ=DAILY;COUNT=5", "2027-03-01T09:00:00Z", {
      exdate: ["2027-03-02T09:00:00Z", "2027-03-05T09:00:00Z"],
    });
    expect(result).toEqual({ inFeed: 3, inCalendar: 3 });
  });

  test("a changed event takes the place of its date", async () => {
    const result = await count("FREQ=DAILY;COUNT=5", "2027-03-01T09:00:00Z", { changed: "2027-03-03T09:00:00Z" });
    expect(result).toEqual({ inFeed: 5, inCalendar: 5 });
  });
});
