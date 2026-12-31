import { expect, test } from "bun:test";
import { itemKey, type SourcedCalendarItem, viewWindow } from "./calendar-model";
import { omittedRange, planCloudFirstPicture, remainingOmitted, unplannedItems } from "./first-picture";

const dateConfig = { timeZone: "Europe/Berlin", weekStartsOn: 1 as const };
const event = (id: string, start: string, end: string, calendarId = "Team01"): SourcedCalendarItem => ({
  type: "event",
  appId: "spaces",
  calendarId,
  id,
  title: id,
  time: { kind: "instant", start, end, timeZone: "Europe/Berlin" },
  location: null,
  status: "confirmed",
  transparency: "busy",
  occurrence: null,
  ref: null,
  open: null,
  version: "1",
});
const dateEvent = (id: string, start: string, end: string): SourcedCalendarItem => ({
  ...event(id, start, end),
  time: { kind: "date", start, end },
});
/** 24 one-hour entries on Wednesday, October 21, 2026, and a quiet Monday. */
const crowded = Array.from({ length: 24 }, (_, index) =>
  event(`Busy${String(index).padStart(2, "0")}`, "2026-10-21T06:00:00Z", "2026-10-21T07:00:00Z"),
);
const quiet = event("Quiet", "2026-10-19T08:00:00Z", "2026-10-19T09:00:00Z");
const month = { view: "month" as const, date: "2026-10-07" };
const range = viewWindow(month, "2026-10-21", dateConfig);

test("the month's first picture keeps what a crowded cell can draw and counts the rest; other views stay whole", () => {
  const items = [...crowded, quiet];
  const picture = planCloudFirstPicture(items, month, range, dateConfig);
  expect(picture.items.length).toBeLessThan(items.length);
  expect(picture.items.map(itemKey)).toContain(itemKey(quiet));
  expect(picture.omittedByDay).toEqual({ "2026-10-21": items.length - picture.items.length });
  for (const view of ["day", "week", "2weeks", "3weeks", "4weeks", "list"] as const) {
    const route = { view, date: "2026-10-21" };
    expect(planCloudFirstPicture(items, route, viewWindow(route, "2026-10-21", dateConfig), dateConfig)).toEqual({ items });
  }
  // an entry to keep, such as one of an app that was not read in full, stays and leaves its day's count
  const left = crowded.find((item) => !picture.items.includes(item));
  if (!left) throw new Error("The crowded day kept every entry");
  const kept = planCloudFirstPicture(items, month, range, dateConfig, [left]);
  expect(kept.items).toEqual([...picture.items, left].sort((a, b) => items.indexOf(a) - items.indexOf(b)));
  expect(kept.omittedByDay).toEqual({ "2026-10-21": (picture.omittedByDay?.["2026-10-21"] ?? 0) - 1 });
  // a month whose days all fit carries everything and no count
  expect(planCloudFirstPicture([quiet], month, range, dateConfig)).toEqual({ items: [quiet] });
});

test("the chosen day stays whole, because a phone lists all of it below its month", () => {
  const items = [...crowded, quiet];
  expect(planCloudFirstPicture(items, { view: "month", date: "2026-10-21" }, range, dateConfig)).toEqual({ items });
});

test("an entry counts on the days the month draws it: a bar on each, what takes less than a day on its first", () => {
  const omitted = { "2026-10-20": 5, "2026-10-21": 5 };
  const after = (item: SourcedCalendarItem) => remainingOmitted(omitted, [], [item], () => true, dateConfig);
  expect(after(dateEvent("Fair", "2026-10-19", "2026-10-22"))).toEqual({ "2026-10-20": 4, "2026-10-21": 4 });
  // late evening in Berlin is the next day in UTC; a range that stops at midnight ends the day before
  expect(after(event("Late", "2026-10-20T21:00:00Z", "2026-10-20T22:00:00Z"))).toEqual({ "2026-10-20": 4, "2026-10-21": 5 });
  expect(after(event("Night", "2026-10-20T20:00:00Z", "2026-10-21T08:00:00Z"))).toEqual({ "2026-10-20": 4, "2026-10-21": 5 });
});

test("the cut days read again as one range, and each arriving entry leaves the count of its days", () => {
  expect(omittedRange({ "2026-10-23": 1, "2026-10-21": 4 }, dateConfig)).toEqual({
    from: "2026-10-20T22:00:00.000Z",
    to: "2026-10-23T22:00:00.000Z",
  });
  expect(omittedRange({}, dateConfig)).toBeNull();

  const picture = planCloudFirstPicture([...crowded, quiet], month, range, dateConfig);
  const omitted = picture.omittedByDay ?? {};
  const counted = () => true;
  const missing = crowded.filter((item) => !picture.items.includes(item));
  // two arrive: the day counts two fewer; an entry already shown changes nothing
  const partial = [...picture.items, ...missing.slice(0, 2)];
  expect(remainingOmitted(omitted, picture.items, partial, counted, dateConfig)).toEqual({
    "2026-10-21": (omitted["2026-10-21"] ?? 0) - 2,
  });
  // all arrived: nothing is left out
  expect(remainingOmitted(omitted, picture.items, [...picture.items, ...missing], counted, dateConfig)).toBeUndefined();
  // an entry of a calendar the first picture did not plan was never counted
  const late = event("Late", "2026-10-21T10:00:00Z", "2026-10-21T11:00:00Z", "Other1");
  expect(remainingOmitted(omitted, picture.items, [...picture.items, late], (item) => item.calendarId === "Team01", dateConfig)).toEqual(
    omitted,
  );
});

test("entries of an app the server did not read in full stay whole", () => {
  const spaces = event("Ours", "2026-10-21T06:00:00Z", "2026-10-21T07:00:00Z");
  const late = { ...event("Theirs", "2026-10-21T06:00:00Z", "2026-10-21T07:00:00Z"), appId: "meetings" };
  const cut = { ...event("Short", "2026-10-21T06:00:00Z", "2026-10-21T07:00:00Z"), appId: "academy" };
  const reads = [
    { appId: "spaces", state: "ok" as const, error: null },
    { appId: "meetings", state: "pending" as const, error: null },
    { appId: "academy", state: "truncated" as const, error: null },
  ];
  expect(unplannedItems([spaces, late, cut], reads)).toEqual([late]);
});
