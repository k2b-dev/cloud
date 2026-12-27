import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { createICalContent } from "./ical";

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

    expect(content).toContain("RRULE:FREQ=WEEKLY;COUNT=4;INTERVAL=2;BYDAY=MO,WE;WKST=SU\r\n");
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
