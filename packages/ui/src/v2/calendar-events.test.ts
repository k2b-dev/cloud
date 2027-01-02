import { expect, test } from "bun:test";
import { type CalendarEvent, calendarEvents } from "./calendar-events";

const days = (...events: CalendarEvent[]) => calendarEvents(events, "2026-03-29", "2026-03-31", "Europe/Berlin", "de", "Ganztägig");

test("an instant uses the calendar's zone, a wall time stays local, and all-day entries lead", () => {
  const local = { id: "local", start: "2026-03-29T04:30", title: "Lager" };
  const events = days(
    local,
    { id: "after", start: "2026-03-29T01:15Z", title: "B" },
    { id: "before", start: "2026-03-28T23:15Z", title: "A" },
    { id: "day", start: "2026-03-29", title: "Urlaub" },
  );
  expect(events.get("2026-03-29")?.map(({ event, time }) => [event.id, time])).toEqual([
    ["day", "Ganztägig"],
    ["before", "00:15"],
    ["after", "03:15"],
    ["local", "04:30"],
  ]);
  expect(events.get("2026-03-29")?.at(-1)?.event).toBe(local);
});

test("ends are exclusive even at local midnight after a clock change, and an event with no end stays on one day", () => {
  const events = days(
    { id: "late", start: "2026-03-29T23:55", title: "Late" },
    { id: "midnight", start: "2026-03-28T22:00Z", end: "2026-03-29T22:00Z", title: "Midnight" },
    { id: "holiday", start: "2026-03-29", end: "2026-03-31", title: "Holiday" },
    { id: "night", start: "2026-03-30T21:59Z", end: "2026-03-30T22:01Z", title: "Night" },
  );
  expect([...events].map(([day, entries]) => [day, entries.map((item) => item.event.id)])).toEqual([
    ["2026-03-29", ["holiday", "midnight", "late"]],
    ["2026-03-30", ["holiday", "night"]],
    ["2026-03-31", ["night"]],
  ]);
});

test("the visible weeks bound long ranges, invalid and unrelated events stay out", () => {
  const events = days(
    { id: "span", start: "1900-01-01", end: "2200-01-01", title: "Long" },
    { id: "bad", start: "not a date", title: "Bad" },
    { id: "other", start: "2026-04-01", title: "Other" },
  );
  expect([...events.values()].map((entries) => entries.map(({ event }) => event.id))).toEqual([["span"], ["span"], ["span"]]);
});

test("an event of a day without a time says none and stands between the all-day and the timed ones", () => {
  const events = days(
    { id: "timed", start: "2026-03-29T00:00", title: "Midnight" },
    { id: "delivery", start: "2026-03-29", allDay: false, title: "Delivery" },
    { id: "fair", start: "2026-03-29", end: "2026-03-31", allDay: false, title: "Fair" },
    { id: "instant", start: new Date("2026-03-29T10:00Z"), allDay: false, title: "Instant" },
    { id: "closed", start: "2026-03-29", title: "Closed" },
  );
  expect(events.get("2026-03-29")?.map(({ event, time }) => [event.id, time])).toEqual([
    ["closed", "Ganztägig"],
    ["delivery", undefined],
    ["fair", undefined],
    ["timed", "00:00"],
    ["instant", "12:00"],
  ]);
  expect(events.get("2026-03-30")?.map(({ event, time }) => [event.id, time])).toEqual([["fair", undefined]]);
});
