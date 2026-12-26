import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { createDomTestHarness, type DomTestHarness } from "../../../test/dom";
import { manualClock } from "../../../test/manual-clock";
import type { Calendar } from "./calendar";
import { dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarEvent, TimeCalendarLoad, TimeCalendarPlace, TimeCalendarProps, TimeCalendarStep } from "./types";
import type { ViewHandle } from "./view";

// It reaches a Solid module, which only the preload of the behavior tests can compile.
const { createCalendar, measureCalendar } = await import("./calendar");

let dom: DomTestHarness;
let dispose = () => {};
beforeEach(() => {
  dom = createDomTestHarness();
});
afterEach(async () => {
  dispose();
  await dom.cleanup();
});

/** A calendar without a picture: it writes down what the application hears and what the view is asked to show. */
const calendarAt = (place: TimeCalendarPlace, options: Partial<TimeCalendarProps> = {}, width = 1200) => {
  const clock = manualClock();
  const heard: string[] = [];
  const asked: { range: string; signal: AbortSignal }[] = [];
  const shown: string[] = [];
  const [given, setPlace] = createSignal(place);
  const [load, setLoad] = createSignal<TimeCalendarLoad[] | undefined>(options.load ? [...options.load] : undefined);
  const [events, setEvents] = createSignal<readonly TimeCalendarEvent[]>(options.events ?? []);
  let calendar!: Calendar;
  createRoot((end) => {
    dispose = end;
    calendar = createCalendar(
      {
        timeZone: "Europe/Berlin",
        now: "2027-03-10T09:24:00Z",
        onPlaceChange: ({ step, date, from }, { history }) => heard.push(`${history} ${step} ${date}${from ? ` from ${from}` : ""}`),
        onVisibleChange: ({ from, to }) => heard.push(`shows ${from} ${to}`),
        onNeed: ({ from, to }, signal) => asked.push({ range: `${from} ${to}`, signal }),
        ...options,
        get place() {
          return given();
        },
        get load() {
          return load();
        },
        get events() {
          return events();
        },
      },
      clock,
    );
  });
  const handle: ViewHandle = {
    show: (how) => shown.push(`${how} ${keyOfDay(calendar.from())}`),
    spotAt: () => ({ day: dayOfKey("2027-03-24") }),
    rectOf: () => undefined,
    rollAt: () => false,
    reveal: () => {},
    finish: () => {},
  };
  calendar.attach(handle);
  const resize = (to: number) => measureCalendar(calendar, { width: to, height: 784, head: 56 }, () => 56);
  resize(width);
  clock.run(200);
  return {
    calendar,
    clock,
    heard,
    asked,
    shown,
    resize,
    setPlace,
    setLoad,
    setEvents,
    first: () => keyOfDay(calendar.from()),
    day: () => keyOfDay(calendar.day()),
  };
};

test("twelve quick clicks are twelve weeks, and the application hears of the last one only", () => {
  const { calendar, clock, heard, shown, first, day } = calendarAt({ step: "week", date: "2027-03-17" });
  expect(heard).toEqual(["shows 2027-03-15 2027-03-22"]);
  for (let click = 0; click < 12; click++) {
    calendar.turn(1);
    clock.run(20);
    // Weeks that glide past on the way are not where it stands.
    calendar.arrive(dayOfKey("2027-03-22"));
  }
  expect([first(), day(), shown.length]).toEqual(["2027-06-07", "2027-06-09", 12]);
  clock.run(200);
  expect(heard.slice(1)).toEqual(["replace week 2027-06-09", "shows 2027-06-07 2027-06-14"]);
});

test("months, a year with the 29th of February and a week over New Year page to days that exist", () => {
  const month = calendarAt({ step: "month", date: "2027-01-31" });
  month.calendar.turn(1);
  expect([month.first(), month.day()]).toEqual(["2027-02-01", "2027-02-01"]);
  month.calendar.turn(1);
  // The month that holds today chooses today.
  expect([month.first(), month.day()]).toEqual(["2027-03-01", "2027-03-10"]);
  dispose();
  const year = calendarAt({ step: "year", date: "2028-02-29" });
  year.calendar.turn(1);
  expect([year.first(), year.day()]).toEqual(["2029-01-01", "2029-02-28"]);
  dispose();
  // 2026 has a 53rd week
  const week = calendarAt({ step: "week", date: "2026-12-28" });
  week.calendar.turn(1);
  expect([week.first(), week.day()]).toEqual(["2027-01-04", "2027-01-04"]);
});

test("the day someone looks at stays in the picture through every step, and the one under the pointer wins", () => {
  const { calendar, clock, heard, first, day } = calendarAt({ step: "week", date: "2027-03-17" });
  calendar.open("day");
  expect(first()).toBe("2027-03-17");
  calendar.open("year");
  expect([first(), day()]).toEqual(["2027-01-01", "2027-03-17"]);
  calendar.open("week", { at: { x: 600, y: 300 } });
  expect([first(), day()]).toEqual(["2027-03-22", "2027-03-24"]);
  clock.run(200);
  // Three steps in one go that end where they began are no step back in the history.
  expect(heard.slice(1)).toEqual(["replace week 2027-03-24", "shows 2027-03-22 2027-03-29"]);
  calendar.open("month");
  clock.run(200);
  expect(heard.at(-2)).toBe("push month 2027-03-24");
});

test("the list goes back to the step it came from", () => {
  const { calendar, first } = calendarAt({ step: "3weeks", date: "2027-04-14" });
  calendar.open("list");
  expect([calendar.view(), first(), calendar.before()]).toEqual(["list", "2027-03-10", "3weeks"]);
  calendar.open(calendar.before());
  expect(calendar.step()).toBe("3weeks");
});

test("a place from outside is shown and not told back, and the calendar's own one given back moves nothing", () => {
  const { calendar, clock, heard, shown, setPlace, first } = calendarAt({ step: "week", date: "2027-03-17" });
  heard.length = 0;
  setPlace({ step: "month", date: "2027-05-05" });
  expect([calendar.step(), first(), shown]).toEqual(["month", "2027-04-26", ["jump 2027-04-26"]]);
  clock.run(200);
  expect(heard).toEqual(["shows 2027-04-26 2027-06-07"]);
  calendar.turn(1);
  clock.run(200);
  expect(heard.at(-2)).toBe("replace month 2027-06-01");
  shown.length = 0;
  // Meanwhile someone paged on: the late answer of the application must not pull the calendar back.
  calendar.turn(1);
  setPlace({ step: "month", date: "2027-06-01" });
  expect([shown.length, first()]).toEqual([1, "2027-06-28"]);
});

test("while a gesture lasts nothing is told, and afterwards all of it at once", () => {
  const { calendar, clock, heard } = calendarAt({ step: "week", date: "2027-03-17" });
  heard.length = 0;
  const release = calendar.hold();
  calendar.open("month");
  clock.run(1000);
  calendar.open("year");
  clock.run(1000);
  expect(heard).toEqual([]);
  release();
  release();
  clock.run(200);
  expect(heard).toEqual(["push year 2027-03-17", "shows 2027-01-01 2028-01-01"]);
});

test("a narrow calendar shows another step and comes back to the chosen one", () => {
  const { calendar, resize, clock, heard } = calendarAt({ step: "3weeks", date: "2027-03-17" });
  heard.length = 0;
  resize(390);
  expect([calendar.step(), calendar.view(), calendar.offered().join()]).toEqual(["month", "phone", "week,month,year"]);
  clock.run(200);
  resize(1200);
  clock.run(200);
  expect(calendar.step()).toBe("3weeks");
  // Nobody chose another step, so the history stays as it is.
  expect(heard.filter((line) => line.startsWith("push"))).toEqual([]);
});

test("typed text: another step, today and pages of a month wait, and only rolling and the pages of the hours go on", () => {
  const { calendar, first, setPlace } = calendarAt({ step: "week", date: "2027-03-17" });
  const release = calendar.keep();
  calendar.open("month");
  calendar.goToNow();
  expect([calendar.step(), first()]).toEqual(["week", "2027-03-15"]);
  calendar.turn(1);
  expect(first()).toBe("2027-03-22");
  // The address is not a click beside the window; what was typed has to outlive it.
  setPlace({ step: "month", date: "2027-04-14" });
  expect(calendar.step()).toBe("month");
  calendar.turn(1);
  expect(first()).toBe("2027-03-29");
  calendar.roll(1);
  expect(first()).toBe("2027-04-05");
  release();
  calendar.turn(1);
  expect(first()).toBe("2027-04-26");
});

test("only days that are missing are asked for, a range left behind is given up, and a failed one can be asked for again", () => {
  const { calendar, clock, asked, setLoad } = calendarAt(
    { step: "week", date: "2027-03-17" },
    { load: [{ from: "2027-03-15", to: "2027-03-22", state: "loaded" }] },
  );
  // One range covers the days on both sides.
  expect(asked.map(({ range }) => range)).toEqual(["2027-03-01 2027-04-05"]);
  expect(calendar.loading()).toBe("loaded");
  calendar.turn(1);
  clock.run(200);
  expect([calendar.loading(), asked.length, asked[0]!.signal.aborted]).toEqual(["loading", 2, false]);
  calendar.goTo(dayOfKey("2028-01-05"));
  clock.run(200);
  expect(asked.at(-1)!.range).toBe("2027-12-20 2028-01-24");
  expect(asked.map(({ signal }) => signal.aborted)).toEqual([true, true, false]);
  setLoad([{ from: "2027-12-20", to: "2028-01-24", state: "failed" }]);
  clock.run(200);
  expect([calendar.loading(), asked.length]).toEqual(["failed", 3]);
  calendar.retry();
  expect([calendar.loading(), asked.at(-1)!.range]).toEqual(["loading", "2028-01-03 2028-01-10"]);
  setLoad([{ from: "2027-12-20", to: "2028-01-24", state: "failed" }]);
  expect(calendar.loading()).toBe("failed");
});

/** An application that answers after some time. `marks` says whether it also names the days it is loading in `load`. */
const answering = (step: TimeCalendarStep, wait: number, marks: boolean, loaded: TimeCalendarLoad[] = []) => {
  let load = loaded;
  const count = { asked: 0, aborted: 0 };
  const set = (next: TimeCalendarLoad[]) => {
    load = next;
    page.setLoad(next);
  };
  const onNeed: TimeCalendarProps["onNeed"] = ({ from, to }, signal) => {
    count.asked++;
    const loading: TimeCalendarLoad = { from, to, state: "loading" };
    const others = () => load.filter((range) => range !== loading);
    if (marks) set([...load, loading]);
    signal.addEventListener("abort", () => {
      count.aborted++;
      set(others());
    });
    if (wait < Infinity) page.clock.after(wait, () => signal.aborted || set([...others(), { from, to, state: "loaded" }]));
  };
  const page = calendarAt({ step, date: "2027-03-17" }, { onNeed });
  // Only now, because the first asking needs a page that can answer.
  set(loaded);
  return { ...page, count };
};

test("however long an answer takes, no step gives up a request it still needs or asks for the same days twice", () => {
  const year: TimeCalendarLoad = { from: "2027-01-01", to: "2028-01-01", state: "loaded" };
  for (const step of ["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"] as const) {
    for (const wait of [50, 500, 5000, Infinity]) {
      for (const marks of [true, false]) {
        for (const loaded of step === "year" ? [[], [year]] : [[]]) {
          const { calendar, clock, count } = answering(step, wait, marks, loaded);
          for (let time = 0; time < 50; time++) {
            // Another day in the same picture asks for nothing new.
            calendar.choose(dayOfKey("2027-03-17") + (time % 2));
            clock.run(400);
          }
          // The year itself, and once it is there the one on either side.
          const beside = step === "year" && (loaded.length > 0 || wait < Infinity) ? 2 : 0;
          const asked = beside + (loaded.length > 0 ? 0 : 1);
          expect({ step, wait, marks, loaded, ...count }).toEqual({ step, wait, marks, loaded, asked, aborted: 0 });
          dispose();
        }
      }
    }
  }
});

test("the year someone pages to keeps its request, and only one out of reach is given up", () => {
  const { calendar, clock, asked, setLoad } = calendarAt(
    { step: "year", date: "2027-03-17" },
    { load: [{ from: "2027-01-01", to: "2028-01-01", state: "loaded" }] },
  );
  setLoad([{ from: "2027-01-01", to: "2028-01-01", state: "loaded" }]);
  clock.run(200);
  expect(asked.map(({ range }) => range)).toEqual(["2028-01-01 2029-01-01", "2026-01-01 2027-01-01"]);
  calendar.turn(1);
  clock.run(200);
  // 2028 is on its way already, also its 366th day, and 2026 is out of reach now.
  expect(asked.map(({ signal }) => signal.aborted)).toEqual([false, true]);
});

test("new data draws only the weeks that changed", () => {
  const event = (id: string, date: string, title = id): TimeCalendarEvent => ({
    id,
    title,
    start: `${date}T09:00:00Z`,
    end: `${date}T10:00:00Z`,
  });
  const { calendar, setEvents } = calendarAt(
    { step: "month", date: "2027-03-17" },
    { events: [event("a", "2027-03-09"), event("b", "2027-03-17"), event("c", "2027-03-24")] },
  );
  const weeks = () => ["2027-03-08", "2027-03-15", "2027-03-22"].map((key) => calendar.index().week(dayOfKey(key)));
  const before = weeks();
  setEvents([event("a", "2027-03-09"), event("b", "2027-03-17", "changed"), event("c", "2027-03-24")]);
  expect(weeks().map((week, at) => week === before[at])).toEqual([true, false, true]);
  calendar.setChanged(new Map([["c", event("c", "2027-03-10")]]));
  expect(weeks().map((week) => week.length)).toEqual([2, 1, 0]);
});
