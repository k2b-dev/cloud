import { expect, test } from "bun:test";
import { toJSON } from "seroval";
import { drawnItem, type SourcedCalendarItem } from "./calendar-model";
import { restoreItem, snapshotItem } from "./calendar-snapshot";

const event: SourcedCalendarItem = {
  type: "event",
  appId: "spaces",
  calendarId: "Team01",
  id: "Event1",
  title: "Team meeting",
  time: { kind: "instant", start: "2026-10-14T08:00:00Z", end: "2026-10-14T09:00:00Z", timeZone: "Europe/Berlin" },
  location: null,
  status: "confirmed",
  transparency: "busy",
  occurrence: null,
  ref: { type: "spaces.item", id: "Event1" },
  open: { rel: "open", href: "/app/spaces/Team01?item=Event1" },
  version: "private-version",
};

test("first-picture transport preserves every drawn fact across event, date, deadline and busy variants", () => {
  const items: SourcedCalendarItem[] = [
    event,
    { ...event, location: "Warehouse", status: "cancelled" },
    { ...event, time: { ...event.time, timeZone: null } },
    { ...event, time: { kind: "date", start: "2026-10-14", end: "2026-10-17" } },
    { ...event, time: { kind: "date", start: "2026-10-14", end: "2026-10-17" }, location: "Fair", status: "cancelled" },
    {
      type: "deadline",
      appId: "spaces",
      calendarId: "Team01",
      id: "Due001",
      title: "Inventory",
      due: { kind: "date", date: "2026-10-14" },
      done: false,
      occurrence: null,
      ref: null,
      open: null,
      version: "1",
    },
    {
      type: "deadline",
      appId: "spaces",
      calendarId: "Team01",
      id: "Due002",
      title: "Inventory",
      due: { kind: "instant", at: "2026-10-14T08:00:00Z", timeZone: "America/Chicago" },
      done: true,
      occurrence: null,
      ref: null,
      open: null,
      version: "1",
    },
    { type: "busy", appId: "absence", calendarId: "Team01", id: "Busy01", time: event.time, status: "confirmed", transparency: "busy" },
    {
      type: "busy",
      appId: "absence",
      calendarId: "Team01",
      id: "Busy02",
      time: { kind: "date", start: "2026-10-14", end: "2026-10-17" },
      status: "cancelled",
      transparency: "busy",
    },
  ];
  expect(items.map(snapshotItem).map(restoreItem)).toEqual(items.map(drawnItem));
  expect(JSON.stringify(items.map(snapshotItem))).not.toContain("private-version");
  // Measure the actual island serializer, not plain JSON: the first-picture saving must survive Seroval encoding.
  const before = Buffer.byteLength(JSON.stringify(toJSON(items.map(drawnItem))));
  const after = Buffer.byteLength(JSON.stringify(toJSON(items.map(snapshotItem))));
  expect(after).toBeLessThan(before * 0.75);
});
