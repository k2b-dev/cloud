import { expect, test } from "bun:test";
import type { CalendarItem, SpaceItem } from "@/contracts";
import { type KnownSeries, movedSeries } from "./series-move";

const at = (day: number, hour: number) => `2026-10-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
const span = (day: number, from: number, to: number) => ({ start: new Date(at(day, from)), end: new Date(at(day, to)) });
const series = { rrule: "FREQ=WEEKLY;COUNT=4", dtstart: at(5, 9) };
const entry = { id: "Series:2", startsAt: at(12, 9), endsAt: at(12, 10), allDay: false, recurrence: series } as CalendarItem;
const seen: KnownSeries = { drawn: series, saved: series };
/** The series as it is stored by now, two hours long, because the same person has just stretched it. */
const stored = { startsAt: at(5, 9), endsAt: at(5, 11), recurrence: series } as SpaceItem;
const dateConfig = { timeZone: "UTC" };

test("a series that was just made longer keeps that length when it is moved before the calendar has read it", () => {
  const moved = movedSeries({
    entry,
    known: seen,
    series: stored,
    shown: span(12, 9, 11),
    next: span(13, 9, 11),
    change: "move",
    dateConfig,
  });
  expect(moved).toMatchObject({ startsAt: at(6, 9), endsAt: at(6, 11), expectedRecurrence: series });
});

test("an event that was changed on its own makes its series longer by the difference only", () => {
  const changed = { ...entry, startsAt: at(12, 14), endsAt: at(12, 17), recurrence: null } as CalendarItem;
  const moved = movedSeries({
    entry: changed,
    known: seen,
    series: stored,
    shown: span(12, 14, 17),
    next: span(12, 14, 18),
    change: "resize",
    dateConfig,
  });
  expect(moved).toMatchObject({ startsAt: at(5, 9), endsAt: at(5, 12) });
});

test("nothing is saved for a series whose repetition the same person has just removed", () => {
  const known = { drawn: series, saved: null };
  const next = span(13, 9, 10);
  expect(movedSeries({ entry, known, series: stored, shown: span(12, 9, 10), next, change: "move", dateConfig })).toBeNull();
});

test("a series that is moved across a change of the clocks keeps the time at which it was dropped", () => {
  const berlin = { timeZone: "Europe/Berlin" };
  const late = { ...entry, startsAt: at(19, 9), endsAt: at(19, 10) };
  // From 11:00 on October 19 to 11:00 on October 26, one day after the clocks went back.
  const next = { start: new Date(at(26, 10)), end: new Date(at(26, 11)) };
  const moved = movedSeries({
    entry: late,
    known: seen,
    series: { ...stored, endsAt: at(5, 10) },
    shown: span(19, 9, 10),
    next,
    change: "move",
    dateConfig: berlin,
  });
  expect(moved).toMatchObject({ startsAt: at(12, 9), endsAt: at(12, 10) });
});
