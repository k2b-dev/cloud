import { dates } from "@k2b/stdlib";
import ICAL from "ical.js";
import type { SpaceItem } from "../contracts";
import { buildEventInvitation } from "./calendar-invitations";
import { createICalContent } from "./ical";
import { expandRecurringEvents } from "./recurrence";

/** An event the way the tests name it: instants as ISO text. */
export type FixtureEvent = {
  startsAt: string;
  endsAt: string;
  allDay?: boolean;
  rrule?: string;
  dtstart?: string;
  exdate?: string[];
};

type FeedItem = Parameters<typeof createICalContent>[0]["items"][number];

export const fixtureSpace = {
  id: "11111111-1111-1111-1111-111111111111",
  short_id: "space1",
  name: "Team Space",
  description: "Shared schedule",
  color: "#3b82f6",
  ical_token: "token",
  created_at: new Date("2026-06-01T08:00:00.000Z"),
  updated_at: new Date("2026-06-01T08:00:00.000Z"),
};

export const feedItem = (shortId: string, overrides: Partial<FeedItem> = {}): FeedItem => ({
  id: shortId,
  shortId,
  title: shortId,
  description: null,
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  deadlineDate: null,
  priority: null,
  recurrenceRrule: null,
  recurrenceDtstart: null,
  recurrenceExdate: [],
  recurringEventId: null,
  recurringEventShortId: null,
  recurringEventAllDay: null,
  recurrenceId: null,
  createdAt: new Date("2026-06-01T08:00:00.000Z"),
  ...overrides,
});

export const feedEvent = (shortId: string, event: FixtureEvent, overrides: Partial<FeedItem> = {}): FeedItem =>
  feedItem(shortId, {
    startsAt: new Date(event.startsAt),
    endsAt: new Date(event.endsAt),
    allDay: event.allDay ?? false,
    recurrenceRrule: event.rrule ?? null,
    recurrenceDtstart: event.rrule ? new Date(event.dtstart ?? event.startsAt) : null,
    recurrenceExdate: (event.exdate ?? []).map((date) => new Date(date)),
    ...overrides,
  });

export const feedText = (timeZone: string, items: FeedItem[]): Promise<string> =>
  createICalContent({ space: fixtureSpace, items, baseUrl: "https://cloud.test", appName: "Cloud", dateConfig: { timeZone } });

export const invitationText = (
  timeZone: string,
  event: FixtureEvent,
  overrides: Partial<Parameters<typeof buildEventInvitation>[0]> = {},
): string => {
  const item: SpaceItem = {
    id: "22222222-2222-2222-2222-222222222222",
    spaceId: fixtureSpace.id,
    columnId: "33333333-3333-3333-3333-333333333333",
    title: "Planning",
    description: null,
    location: null,
    url: null,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    allDay: event.allDay ?? false,
    deadline: null,
    deadlineAllDay: false,
    estimatedDurationMinutes: null,
    activeBlockerCount: 0,
    priority: null,
    recurrence: event.rrule ? { rrule: event.rrule, dtstart: event.dtstart ?? event.startsAt, exdate: event.exdate ?? [] } : null,
    recurringEventId: null,
    recurrenceId: null,
    rank: "1024",
    completedAt: null,
    createdBy: null,
    createdByWorkload: false,
    createdAt: "2026-06-01T08:00:00.000Z",
    updatedAt: "2026-06-01T08:00:00.000Z",
    lastActivityAt: "2026-06-01T08:00:00.000Z",
  };
  return buildEventInvitation({
    item,
    uid: "event1@spaces.cloud",
    sequence: 2,
    method: "request",
    organizer: { name: "Alex", address: "alex@example.com" },
    attendees: [{ name: "Sam", address: "sam@example.com" }],
    timeZone,
    ...overrides,
  });
};

/** Every kind of entry the feed writes, for a comparison of whole files. */
export const everyKindOfEntry = (): FeedItem[] => [
  feedEvent("summer", { startsAt: "2026-06-01T07:00:00Z", endsAt: "2026-06-01T08:00:00Z" }),
  feedEvent("winter", { startsAt: "2027-01-04T08:00:00Z", endsAt: "2027-01-04T09:00:00Z" }),
  feedEvent("oneday", { startsAt: "2027-01-04T23:00:00Z", endsAt: "2027-01-05T22:59:59.999Z", allDay: true }),
  feedEvent("threedays", { startsAt: "2026-07-05T22:00:00Z", endsAt: "2026-07-08T21:59:59.999Z", allDay: true }),
  feedItem("duedate", { deadlineDate: "2026-10-24" }),
  feedItem("duetime", { deadline: new Date("2027-02-09T23:30:00Z") }),
  feedEvent("series", {
    startsAt: "2026-06-01T07:00:00Z",
    endsAt: "2026-06-01T08:00:00Z",
    rrule: "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270630T215959Z",
    exdate: ["2026-06-08T07:00:00Z", "2026-11-02T08:00:00Z"],
  }),
  feedEvent(
    "changed",
    { startsAt: "2026-11-09T10:00:00Z", endsAt: "2026-11-09T11:00:00Z" },
    {
      recurringEventId: "series",
      recurringEventShortId: "series",
      recurringEventAllDay: false,
      recurrenceId: new Date("2026-11-09T08:00:00Z"),
    },
  ),
  feedEvent("days", {
    startsAt: "2026-06-01T22:00:00Z",
    endsAt: "2026-06-02T21:59:59.999Z",
    allDay: true,
    rrule: "FREQ=WEEKLY;UNTIL=20270630T215959Z",
    exdate: ["2026-06-15T22:00:00Z", "2026-11-02T23:00:00Z"],
  }),
  feedEvent(
    "changedday",
    { startsAt: "2026-11-11T23:00:00Z", endsAt: "2026-11-12T22:59:59.999Z", allDay: true },
    { recurringEventId: "days", recurringEventShortId: "days", recurringEventAllDay: true, recurrenceId: new Date("2026-11-09T23:00:00Z") },
  ),
];

/** Compares the text, so that both sides decide alike at the edges: a day in a file has no instant. */
const startsWithin = (from: string, to: string) => (event: string) => event >= from && event < to;

const readTime = (time: ICAL.Time): string => {
  if (time.isDate) return time.toString();
  if (time.zone === ICAL.Timezone.localTimezone) throw new Error(`The file does not define the time zone of ${time.toString()}`);
  return new Date(time.toUnixTime() * 1000).toISOString();
};

/** The events a calendar program finds in a file by their start: instants, or for all day dates (the end not included). */
export const readEvents = (file: string, from: string, to: string): string[] => {
  const found: string[] = [];
  for (const component of new ICAL.Component(ICAL.parse(file)).getAllSubcomponents("vevent")) {
    if (component.hasProperty("recurrence-id")) continue;
    // The library relates the changed events of the file to their series.
    const event = new ICAL.Event(component);
    const add = (start: ICAL.Time, end: ICAL.Time) => found.push(`${readTime(start)}/${readTime(end)}`);
    if (!event.isRecurring()) {
      add(event.startDate, event.endDate);
      continue;
    }
    const iterator = event.iterator();
    for (let next = iterator.next(); next && readTime(next) < to; next = iterator.next()) {
      const occurrence = event.getOccurrenceDetails(next);
      add(occurrence.startDate, occurrence.endDate);
    }
  }
  return found.filter(startsWithin(from, to)).sort();
};

/** The events Spaces calculates for the same entry, in the form of `readEvents`. */
export const spacesEvents = (timeZone: string, event: FixtureEvent, from: string, to: string): string[] => {
  const dateKey = (date: string | Date) => dates.formatDateKey(date, { timeZone });
  const lastDay = new Date(new Date(event.endsAt).getTime() - 1);
  const days = (Date.parse(dateKey(lastDay)) - Date.parse(dateKey(event.startsAt))) / 86_400_000 + 1;
  return expandRecurringEvents({
    events: [
      {
        id: "event",
        title: "",
        start: event.startsAt,
        end: event.endsAt,
        allDay: event.allDay,
        ...(event.rrule ? { recurrence: { rrule: event.rrule, dtstart: event.dtstart ?? event.startsAt, exdate: event.exdate } } : {}),
      },
    ],
    rangeStart: new Date(Date.parse(from) - 172_800_000),
    rangeEnd: new Date(Date.parse(to) + 172_800_000),
    expansionLimit: 10_000,
    dateConfig: { timeZone },
  })
    .map(({ start, end }) =>
      event.allDay
        ? `${dateKey(start)}/${new Date(Date.parse(dateKey(start)) + days * 86_400_000).toISOString().slice(0, 10)}`
        : `${new Date(start).toISOString()}/${new Date(end).toISOString()}`,
    )
    .filter(startsWithin(from, to))
    .sort();
};
