import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { createDomTestHarness, type DomTestHarness } from "../../../test/dom";
import { manualClock } from "../../../test/manual-clock";
import type { TimeCalendarEvent } from "./types";

// They reach the messages of v2, which need a document as soon as they load.
let createCalendar: typeof import("./calendar").createCalendar;
let createChanges: typeof import("./changes").createChanges;
let dom: DomTestHarness;
let dispose = () => {};
beforeEach(async () => {
  dom = createDomTestHarness();
  ({ createCalendar } = await import("./calendar"));
  ({ createChanges } = await import("./changes"));
});
afterEach(async () => {
  dispose();
  await dom.cleanup();
});

const TOUR = { id: "tour", title: "Rundgang", start: "2027-03-10T09:30", end: "2027-03-10T10:15" };
const OTHER = { id: "other", title: "Von nebenan", start: "2027-03-12" };
const at = (day: number, rest: Partial<TimeCalendarEvent> = {}): Omit<TimeCalendarEvent, "id"> => ({
  title: "Rundgang",
  start: `2027-03-${day}T09:30`,
  end: `2027-03-${day}T10:15`,
  ...rest,
});

/** A calendar without a picture, whose application answers when a test says so. */
const calendarWith = (first: TimeCalendarEvent[]) => {
  const clock = manualClock();
  const [events, setEvents] = createSignal(first);
  return createRoot((end) => {
    dispose = end;
    const calendar = createCalendar(
      {
        timeZone: "Europe/Berlin",
        now: "2027-03-10T09:24:00Z",
        place: { step: "month", date: "2027-03-10" },
        get events() {
          return events();
        },
      },
      clock,
    );
    const save = createChanges(calendar);
    return {
      clock,
      calendar,
      save,
      give: (...more: TimeCalendarEvent[]) => setEvents((all) => [...all, ...more]),
      setEvents,
      /** Makes a new entry, and says what answers for it. */
      make(event: Omit<TimeCalendarEvent, "id">) {
        const { promise, resolve, reject } = Promise.withResolvers<unknown>();
        const outcome = save(
          { ...event, id: calendar.makeId("copy") },
          () => promise,
          () => {},
        );
        return {
          /** Says yes, and with an id also which event it made. */
          yes: async (own?: string) => {
            resolve(own === undefined ? undefined : { id: own });
            await outcome;
          },
          gaveUp: async () => {
            resolve(false);
            await outcome;
          },
          no: async () => {
            reject(new Error("no"));
            await outcome;
          },
        };
      },
      /** What stands in the calendar: the application's events by their ids, and "made" for one that it does not have yet. */
      shown: () =>
        calendar
          .index()
          .all.map(({ id }) => (calendar.isMade(id) ? "made" : id))
          .sort(),
    };
  });
};

test("a new entry stands there exactly once until the application's own event is there, in whatever order they come", async () => {
  type Step = "yes" | "named" | "other" | "own";
  const ways: Step[][] = [
    ["yes", "own"],
    ["own", "yes"],
    ["other", "yes", "own"],
    ["yes", "other", "own"],
    ["own", "other", "yes"],
    ["other", "own", "yes"],
  ];
  for (const way of [...ways, ...ways.map((way) => way.map((step) => (step === "yes" ? "named" : step)))]) {
    const { make, give, shown } = calendarWith([TOUR]);
    const { yes } = make(at(18));
    const done = new Set<Step>();
    for (const step of way) {
      if (step === "yes" || step === "named") await yes(step === "named" ? "own" : undefined);
      else give(step === "other" ? OTHER : { ...at(18), id: "own" });
      done.add(step);
      expect({ way, step, shown: shown() }).toEqual({
        way,
        step,
        shown: [done.has("own") ? "own" : "made", ...(done.has("other") ? ["other"] : []), "tour"].sort(),
      });
    }
    dispose();
  }
});

test("each of the application's events takes the place of one new entry only", async () => {
  const { make, give, shown } = calendarWith([TOUR]);
  const [first, second, third] = [make(at(18)), make(at(19)), make(at(19))];
  give({ ...at(19), id: "b" });
  expect(shown()).toEqual(["b", "made", "made", "tour"]);
  await Promise.all([first.yes(), second.yes(), third.yes()]);
  give(OTHER);
  expect(shown()).toEqual(["b", "made", "made", "other", "tour"]);
  give({ ...at(18), id: "a" });
  expect(shown()).toEqual(["a", "b", "made", "other", "tour"]);
  give({ ...at(19), id: "c" });
  expect(shown()).toEqual(["a", "b", "c", "other", "tour"]);
});

test("an answer that names the event counts for exactly this one, whatever title and time it has", async () => {
  const { clock, make, give, shown } = calendarWith([TOUR]);
  const [first, second] = [make(at(18)), make(at(18))];
  await second.yes("b");
  // Someone else made the very same event: it takes the place of the one that no answer has named yet.
  give({ ...at(18), id: "twin" });
  expect(shown()).toEqual(["made", "tour", "twin"]);
  await first.yes("a");
  expect(shown()).toEqual(["made", "made", "tour", "twin"]);
  give({ ...at(25), id: "b", title: "Inventur" });
  expect(shown()).toEqual(["b", "made", "tour", "twin"]);
  give({ ...at(26), id: "a", title: "Führung" });
  expect(shown()).toEqual(["a", "b", "tour", "twin"]);
  // One that the application had made already, before it said so.
  const third = make(at(27));
  give({ ...at(28), id: "c", title: "Abbau" });
  expect(shown()).toEqual(["a", "b", "c", "made", "tour", "twin"]);
  await third.yes("c");
  expect(shown()).toEqual(["a", "b", "c", "tour", "twin"]);
  // One that it hides, such as behind a filter.
  await make(at(19)).yes("hidden");
  give(OTHER);
  expect(shown()).toEqual(["a", "b", "c", "made", "other", "tour", "twin"]);
  clock.run(30_000);
  expect(shown()).toEqual(["a", "b", "c", "other", "tour", "twin"]);
});

test("the application's event is known also when it changed the title or the time, and a similar one is not", async () => {
  const { make, give, shown } = calendarWith([TOUR]);
  await make(at(18)).yes();
  // the same time with another title, the same title on another day, and what was there before
  give({ ...at(18), id: "x", title: "Inventur" }, { ...at(22), id: "y" });
  expect(shown()).toEqual(["made", "tour", "x", "y"]);
  give({ ...at(18), id: "own", title: "Kopie von Rundgang", start: "2027-03-18T10:00" });
  expect(shown()).toEqual(["own", "tour", "x", "y"]);
});

test("someone else's event with a similar title does not take the place of a new one that is still being saved", async () => {
  const { make, give, shown } = calendarWith([]);
  const { yes } = make(at(18));
  give({ ...at(18), id: "guests", title: "Rundgang mit Gästen", start: "2027-03-18T14:00", end: "2027-03-18T15:00" });
  expect(shown()).toEqual(["guests", "made"]);
  await yes("own");
  expect(shown()).toEqual(["guests", "made"]);
  give({ ...at(18), id: "own" });
  expect(shown()).toEqual(["guests", "own"]);
});

test("a new entry that the application never shows goes after a while, but only once other events have come", async () => {
  const { clock, make, give, shown } = calendarWith([TOUR]);
  await make(at(18)).yes();
  clock.run(29_000);
  give(OTHER);
  expect(shown()).toEqual(["made", "other", "tour"]);
  clock.run(1_000);
  expect(shown()).toEqual(["other", "tour"]);
  await make(at(19)).yes();
  clock.run(60_000);
  expect(shown()).toEqual(["made", "other", "tour"]);
  give({ ...OTHER, id: "another" });
  expect(shown()).toEqual(["another", "other", "tour"]);
});

test("a refused new entry goes, and one whose event was already there leaves that to the application", async () => {
  const { make, give, setEvents, shown } = calendarWith([TOUR]);
  await make(at(18)).no();
  expect(shown()).toEqual(["tour"]);
  const { no } = make(at(18));
  give({ ...at(18), id: "early" });
  expect(shown()).toEqual(["early", "tour"]);
  // the application takes its own one back and has not refused yet
  setEvents([TOUR]);
  expect(shown()).toEqual(["made", "tour"]);
  await no();
  expect(shown()).toEqual(["tour"]);
  const { gaveUp } = make(at(18));
  give({ ...at(18), id: "early" });
  await gaveUp();
  expect(shown()).toEqual(["early", "tour"]);
});

test("the application's own event is never taken for one that is still being saved, whatever its id", async () => {
  const { calendar, make, give } = calendarWith([]);
  await make(at(18)).yes();
  for (const id of ["new 1", "copy 1", "1"]) {
    give({ ...at(18), id });
    expect([id, calendar.isMade(id)]).toEqual([id, false]);
  }
});

test("taking back a change of an event that someone deleted meanwhile brings nothing back into the picture", async () => {
  const { save, setEvents, shown } = calendarWith([TOUR]);
  await save({ ...TOUR, start: "2027-03-18T09:30", end: "2027-03-18T10:15" }, async () => {});
  setEvents([OTHER]);
  expect(shown()).toEqual(["other"]);
  await save(TOUR, async () => {});
  expect(shown()).toEqual(["other"]);
});
