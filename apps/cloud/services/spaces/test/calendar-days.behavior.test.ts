import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { CalendarItem } from "../src/contracts";
import type { CalendarRange } from "../src/frontend/[id]/_components/calendar/range";
import type { CalendarDays } from "../src/frontend/[id]/_components/workspace/calendar-days";

const UTC = { timeZone: "UTC" };
const item = (id: string, day: string, title = id): CalendarItem => ({
  id,
  spaceId: "Space1",
  spaceName: "Planning",
  spaceColor: "#6366f1",
  title,
  descriptionPreview: null,
  location: null,
  url: null,
  startsAt: `${day}T10:00:00.000Z`,
  endsAt: `${day}T11:00:00.000Z`,
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  columnId: "Colum1",
  assignees: [],
  activeBlockerCount: 0,
});
const settle = async () => {
  for (let turn = 0; turn < 8; turn++) await Promise.resolve();
};

describe("the days of a Space's calendar", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  // The parts of @k2b/ui expect a page as soon as they load.
  let dom: ReturnType<typeof createDomTestHarness>;
  let createCalendarDays: typeof import("../src/frontend/[id]/_components/workspace/calendar-days").createCalendarDays;
  let heldDays: typeof import("../src/frontend/[id]/_components/workspace/calendar-days").heldDays;
  let refreshedDays: typeof import("../src/frontend/[id]/_components/workspace/calendar-days").refreshedDays;
  beforeAll(async () => {
    dom = createDomTestHarness();
    ({ createCalendarDays, heldDays, refreshedDays } = await import("../src/frontend/[id]/_components/workspace/calendar-days"));
  });
  afterAll(() => dom.cleanup());
  let dispose = () => {};
  afterEach(() => dispose());
  type Request = { range: CalendarRange; signal: AbortSignal; resolve: (items: CalendarItem[]) => void; reject: (error: Error) => void };
  const october = { from: "2026-10-05", to: "2026-10-12" };
  const daysWith = (items: CalendarItem[], omitted?: Record<string, number>, visible = () => october) => {
    const requests: Request[] = [];
    let days!: CalendarDays;
    createRoot((end) => {
      dispose = end;
      days = createCalendarDays({
        dateConfig: UTC,
        initial: { items, days: { from: "2026-10-01", to: "2026-11-01" }, omitted },
        load: (range, signal) => new Promise((resolve, reject) => requests.push({ range, signal, resolve, reject })),
        read: (load) => load(),
        visible,
      });
    });
    const titles = () =>
      days
        .items()
        .map((entry) => entry.title)
        .sort();
    return { days, requests, titles };
  };
  const november = { from: "2026-11-01", to: "2026-12-01" };

  test("a day is loaded once its entries are there, and never before", async () => {
    const { days, requests, titles } = daysWith([item("October", "2026-10-05")]);
    void days.need(november, new AbortController().signal);
    expect(days.load()).toEqual([
      { from: "2026-10-01", to: "2026-11-01", state: "loaded" },
      { ...november, state: "loading" },
    ]);
    expect(requests[0]!.range).toEqual({ from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" });
    requests[0]!.resolve([item("November", "2026-11-05")]);
    await settle();
    expect(days.load()).toEqual([{ from: "2026-10-01", to: "2026-12-01", state: "loaded" }]);
    expect(titles()).toEqual(["November", "October"]);
  });

  test("a failure stays with its days until another try, and one the reader left says nothing", async () => {
    const { days, requests } = daysWith([]);
    void days.need(november, new AbortController().signal);
    requests[0]!.reject(new Error("offline"));
    await settle();
    expect(days.load()[1]).toEqual({ ...november, state: "failed" });
    void days.need(november, new AbortController().signal);
    expect(days.load().slice(1)).toEqual([{ ...november, state: "loading" }]);
    requests[1]!.resolve([]);
    await settle();
    expect(days.load()).toHaveLength(1);

    const left = new AbortController();
    void days.need({ from: "2027-01-01", to: "2027-02-01" }, left.signal);
    left.abort();
    expect(days.load()).toHaveLength(1);
    requests[2]!.reject(new Error("aborted"));
    await settle();
    expect(days.load()).toHaveLength(1);
  });

  test("days that were under way while a change was saved are read again", async () => {
    const { days, requests, titles } = daysWith([item("A", "2026-10-05")]);
    void days.need(november, new AbortController().signal);
    days.patch("A", { title: "A moved" });
    requests[0]!.resolve([item("A", "2026-11-05", "A before")]);
    await settle();
    expect(titles()).toEqual(["A moved"]);
    expect(requests).toHaveLength(2);
    requests[1]!.resolve([item("B", "2026-11-05")]);
    await settle();
    expect(titles()).toEqual(["A moved", "B"]);
  });

  test("a refresh that began before a saved change brings nothing back", () => {
    const { days, titles } = daysWith([item("A", "2026-10-05"), item("B", "2026-10-06")]);
    const began = days.version();
    days.patch("A", { title: "A moved" });
    const read = { items: [item("A", "2026-10-05")], days: { from: "2026-10-01", to: "2026-11-01" } };
    days.refresh(read, began);
    expect(titles()).toEqual(["A moved", "B"]);
    // the one that follows the change shows what someone else did
    days.refresh(read, days.version());
    expect(titles()).toEqual(["A"]);
  });

  test("a refresh keeps the entries of other days on show and asks for those days again", async () => {
    const { days, requests, titles } = daysWith([item("October", "2026-10-05")]);
    void days.need(november, new AbortController().signal);
    requests[0]!.resolve([item("November", "2026-11-05")]);
    await settle();
    days.refresh({ items: [item("October", "2026-10-05", "Renamed")], days: { from: "2026-10-01", to: "2026-11-01" } }, days.version());
    expect(titles()).toEqual(["November", "Renamed"]);
    expect(days.load()).toEqual([{ from: "2026-10-01", to: "2026-11-01", state: "loaded" }]);
  });

  test("another filter replaces everything, also what is still under way", async () => {
    const { days, requests, titles } = daysWith([item("Event", "2026-10-05")], { "2026-10-05": 3 });
    void days.need(november, new AbortController().signal);
    days.replace({ items: [item("Task", "2026-10-05")], days: { from: "2026-10-01", to: "2026-11-01" } });
    expect(titles()).toEqual(["Task"]);
    expect(days.omitted()).toBeUndefined();
    requests[0]!.resolve([item("Event 2", "2026-11-05")]);
    await settle();
    expect(titles()).toEqual(["Task"]);
    requests[1]!.resolve([item("Task 2", "2026-11-05")]);
    await settle();
    expect(titles()).toEqual(["Task", "Task 2"]);
  });

  test("a day the first picture cut counts nothing any more once it was read whole", async () => {
    const { days, requests } = daysWith([item("A", "2026-10-05")], { "2026-10-05": 2, "2026-10-06": 1 });
    const read = days.readWhole({ from: "2026-10-05", to: "2026-10-06" }, new AbortController().signal);
    requests[0]!.resolve([item("A", "2026-10-05"), item("B", "2026-10-05"), item("C", "2026-10-05")]);
    expect(await read).toHaveLength(3);
    expect(days.omitted()).toEqual({ "2026-10-06": 1 });
    expect(days.items()).toHaveLength(3);
  });

  test("lets go of days far from the ones in view", async () => {
    const { days, requests, titles } = daysWith([item("Old", "2026-10-05")], undefined, () => ({ from: "2029-01-01", to: "2029-01-08" }));
    void days.need({ from: "2029-01-01", to: "2029-02-01" }, new AbortController().signal);
    requests[0]!.resolve([item("New", "2029-01-05")]);
    await settle();
    expect(titles()).toEqual(["New"]);
    expect(days.load()).toEqual([{ from: "2029-01-01", to: "2029-02-01", state: "loaded" }]);
  });

  test("the years beside the one in view stay, so the calendar never asks for them again", async () => {
    const { days, requests } = daysWith([], undefined, () => ({ from: "2026-01-01", to: "2027-01-01" }));
    const years = [
      { from: "2026-01-01", to: "2027-01-01" },
      { from: "2027-01-01", to: "2028-01-01" },
      { from: "2025-01-01", to: "2026-01-01" },
    ];
    for (const [index, year] of years.entries()) {
      void days.need(year, new AbortController().signal);
      requests[index]!.resolve([]);
      await settle();
    }
    expect(days.load()).toEqual([{ from: "2025-01-01", to: "2028-01-01", state: "loaded" }]);
  });

  test("a refresh covers the picture and what the calendar keeps ready, never more than a year", () => {
    expect(refreshedDays({ from: "2026-10-05", to: "2026-10-12" })).toEqual({ from: "2026-08-31", to: "2026-12-21" });
    expect(refreshedDays({ from: "2028-01-01", to: "2029-01-01" })).toEqual({ from: "2028-01-01", to: "2029-01-01" });
    // a list that was read on for two years asks for the second one after the refresh
    expect(refreshedDays({ from: "2027-01-01", to: "2029-01-01" })).toEqual({ from: "2027-01-01", to: "2028-01-02" });
  });

  test("a list over more than a year keeps its first days while it reads on", async () => {
    const { days, requests, titles } = daysWith([item("Old", "2026-10-05")], undefined, () => ({ from: "2026-10-05", to: "2029-02-01" }));
    void days.need({ from: "2029-01-01", to: "2029-02-01" }, new AbortController().signal);
    requests[0]!.resolve([item("New", "2029-01-05")]);
    await settle();
    expect(titles()).toEqual(["New", "Old"]);
    const read = { from: "2028-01-01", to: "2028-02-26" };
    expect(heldDays(read, { from: "2026-10-05", to: "2028-02-26" }, 366)).toEqual({ from: "2025-10-04", to: "2029-02-26" });
    expect(heldDays(read, { from: "2028-01-01", to: "2028-01-08" }, 366)).toEqual({ from: "2026-12-31", to: "2029-02-26" });
  });
});
