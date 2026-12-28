import { afterEach, beforeEach, expect, test } from "bun:test";
import { createMemo, createRoot, createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { createDomTestHarness, type DomTestHarness } from "../../../test/dom";
import { manualClock } from "../../../test/manual-clock";
import type { Calendar } from "./calendar";
import { dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarEvent, TimeCalendarLoad, TimeCalendarPlace, TimeCalendarProps, TimeCalendarStep } from "./types";
import type { ViewHandle } from "./view";

// It reaches a Solid module, which only the preload of the behavior tests can compile.
const { createCalendar, measureCalendar } = await import("./calendar");
const { asPhone } = await import("./phone-first");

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
const calendarAt = (
  place: TimeCalendarPlace,
  options: Partial<TimeCalendarProps> = {},
  /** Its width, or its whole size; without one it is a server's, which knows none. */
  room: number | { width: number; height: number } | undefined = 1200,
  copies?: () => TimeCalendarEvent[],
) => {
  const clock = manualClock();
  const heard: string[] = [];
  const asked: { range: string; signal: AbortSignal }[] = [];
  const shown: string[] = [];
  /** Only gives a place back. A place that the application wants to go to gets the next `go`. */
  const [given, giveBack] = createSignal(place);
  let go = 0;
  const setPlace = (next: TimeCalendarPlace) => giveBack({ ...next, go: ++go });
  let hidden = false;
  const [load, setLoad] = createSignal<TimeCalendarLoad[] | undefined>(options.load ? [...options.load] : undefined);
  const [events, setEvents] = createSignal<readonly TimeCalendarEvent[]>(options.events ?? []);
  // Like a signal that an application sets again after it changed its own `Date` in place.
  const [now, setNow] = createSignal<Date | string>("2027-03-10T09:24:00Z", { equals: false });
  const [inputs, setInputs] = createSignal<Pick<Partial<TimeCalendarProps>, "timeZone" | "steps" | "times" | "weekStart">>({
    timeZone: options.timeZone,
    steps: options.steps,
    times: options.times,
    weekStart: options.weekStart,
  });
  let calendar!: Calendar;
  createRoot((end) => {
    dispose = end;
    const base: TimeCalendarProps = {
      onPlaceChange: ({ step, date, from }, { history }) => heard.push(`${history} ${step} ${date}${from ? ` from ${from}` : ""}`),
      onVisibleChange: ({ from, to }) => heard.push(`shows ${from} ${to}`),
      onNeed: ({ from, to }, signal) => asked.push({ range: `${from} ${to}`, signal }),
      ...options,
      // Each on its own, as a page passes them: a change of one is no change of the others.
      get timeZone() {
        return inputs().timeZone ?? "Europe/Berlin";
      },
      get steps() {
        return inputs().steps;
      },
      get times() {
        return inputs().times;
      },
      get weekStart() {
        return inputs().weekStart;
      },
      get now() {
        return now();
      },
      get place() {
        return given();
      },
      get load() {
        return load();
      },
      get events() {
        return copies ? copies() : events();
      },
    };
    calendar = createCalendar(base, clock);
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
  calendar.isHidden = () => hidden;
  const hide = (hides: boolean) => {
    hidden = hides;
    if (!hides) calendar.appear();
  };
  const resize = (to: number, height = 784) => measureCalendar(calendar, { width: to, height, head: 56 }, () => 56);
  if (typeof room === "number") resize(room);
  else if (room.width) resize(room.width, room.height);
  clock.run(200);
  return {
    calendar,
    clock,
    heard,
    asked,
    shown,
    resize,
    hide,
    setPlace,
    giveBack,
    setLoad,
    setEvents,
    setNow,
    setInputs,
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
  const { calendar, clock, heard, shown, setPlace, giveBack, first } = calendarAt({ step: "week", date: "2027-03-17" });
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
  giveBack({ step: "month", date: "2027-06-01" });
  expect([shown.length, first()]).toEqual([1, "2027-06-28"]);
});

test("a place given back with what the application remembers moves nothing, in no step and however late it comes", () => {
  // What a page can add: the height of an hour, the time at the upper edge, and where the picture begins.
  const added: ((from: string) => Partial<TimeCalendarPlace>)[] = [
    () => ({}),
    () => ({ hourHeight: 60 }),
    () => ({ minute: 400 }),
    () => ({ hourHeight: 60, minute: 400 }),
    (from) => ({ hourHeight: 60, minute: 400, from }),
  ];
  for (const step of ["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"] as const) {
    for (const [field, add] of added.entries()) {
      for (const late of [0, 20, 50, 150]) {
        const start = { step, date: "2027-03-17" };
        const page = calendarAt(
          { ...start, ...add("2027-03-17"), from: undefined },
          {
            onPlaceChange: (place) => {
              const given = { ...place, ...add(page.first()) };
              page.clock.after(late, () => page.giveBack(given));
            },
          },
        );
        const { calendar, clock, shown, first } = page;
        const turned = [first()];
        // The second one begins right after the first was told, so its place comes back in the middle of it.
        for (let swipe = 0; swipe < 4; swipe++) {
          calendar.turn(1);
          turned.push(first());
          clock.run(155);
        }
        const last = first();
        clock.run(1000);
        expect({ step, field, late, first: first(), jumps: shown.filter((how) => how.startsWith("jump")) }).toEqual({
          step,
          field,
          late,
          first: last,
          jumps: [],
        });
        if (step !== "list") expect(new Set(turned).size).toBe(5);
        dispose();
      }
    }
  }
});

test("the place that was told last opens the same picture again, also where another step stands in for the chosen one", () => {
  let seed = 61;
  const random = (below: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * below);
  };
  const all = ["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"] as const;
  const rooms = [
    { width: 390, height: 844 },
    { width: 600, height: 820 },
    { width: 700, height: 900 },
    { width: 844, height: 390 },
    { width: 1126, height: 820 },
  ];
  const offers: Partial<TimeCalendarProps>[] = [
    {},
    { weekStart: 0 },
    { times: false },
    { steps: ["3weeks", "year"] },
    { steps: ["day", "2weeks", "month"] },
  ];
  const pictureOf = ({ calendar }: { calendar: Calendar }) => {
    const { from, to } = calendar.visible();
    return { view: calendar.view(), step: calendar.step(), day: keyOfDay(calendar.day()), from: keyOfDay(from), to: keyOfDay(to) };
  };
  let insteadOfChosen = 0;
  for (let series = 0; series < 1500; series++) {
    const room = rooms[series % rooms.length]!;
    const offer = offers[random(offers.length)]!;
    let told: TimeCalendarPlace = { step: all[random(all.length)]!, date: keyOfDay(dayOfKey("2027-01-01") + random(400)) };
    const page = calendarAt(told, { ...offer, onPlaceChange: (place) => (told = place) }, room);
    const { calendar, clock } = page;
    for (let deed = random(6); deed >= 0; deed--) {
      const choice = random(10);
      if (choice < 3) calendar.turn(random(2) ? 1 : -1);
      else if (choice < 6 && ["weeks", "phone"].includes(calendar.view())) calendar.roll(random(41) - 20);
      else if (choice < 8) calendar.choose(calendar.from() + random(calendar.visible().to - calendar.from()));
      else if (choice < 9) calendar.open(all[random(all.length)]!);
      else page.setPlace({ step: all[random(all.length)]!, date: keyOfDay(calendar.day()), from: keyOfDay(calendar.from()) });
      clock.run(random(2) ? 50 : 300);
      // An application gives a place from outside itself, so it knows it.
      if (choice === 9) told = { step: calendar.chosen(), date: page.day(), from: page.first() };
    }
    clock.run(1000);
    const [before, chosen, wide] = [pictureOf(page), calendar.chosen(), room.width >= 560];
    if (chosen !== before.step) insteadOfChosen++;
    dispose();
    const again = { series, told, ...pictureOf(calendarAt(told, offer, room)) };
    dispose();
    expect(again).toEqual({ series, told, ...before });
    if (wide) continue;
    // A phone's picture from the server, which knows no size, is that one as well.
    const { calendar: unmeasured } = calendarAt(told, offer, { width: 0, height: 0 });
    expect({ series, told, ...pictureOf({ calendar: asPhone(unmeasured) }) }).toEqual({ series, told, ...before });
    dispose();
  }
  expect(insteadOfChosen).toBeGreaterThan(200);
});

test("weeks over New Year open the year someone looked at, on the server, in the browser and as a place given later", () => {
  const phone = { width: 390, height: 844 };
  const yearOf = (place: TimeCalendarPlace, steps: TimeCalendarStep[]) => {
    const seen = [phone, { width: 700, height: 900 }].map((room) => {
      const page = calendarAt(place, { steps }, room);
      const first = [page.first()];
      page.setPlace({ step: "year", date: "2030-05-05" });
      page.setPlace(place);
      first.push(page.first());
      dispose();
      return first;
    });
    const server = asPhone(calendarAt(place, { steps }, { width: 0, height: 0 }).calendar);
    const first = [...seen.flat(), keyOfDay(server.from())];
    dispose();
    expect(first).toEqual(first.map(() => first[0]!));
    return first[0]!.slice(0, 4);
  };
  const told = (step: TimeCalendarStep, date: string, from: string) => ({ step, date, from });
  // The chosen day, when it lies in the weeks that were told, on either side of New Year.
  expect(yearOf(told("3weeks", "2027-01-15", "2026-12-28"), ["3weeks", "year"])).toBe("2027");
  expect(yearOf(told("3weeks", "2026-12-30", "2026-12-28"), ["3weeks", "year"])).toBe("2026");
  // Otherwise the middle of these weeks: the 7th of January, the 31st of December, the 13th of December.
  expect(yearOf(told("3weeks", "2027-06-15", "2026-12-28"), ["3weeks", "year"])).toBe("2027");
  expect(yearOf(told("2weeks", "2027-06-15", "2026-12-28"), ["2weeks", "year"])).toBe("2026");
  expect(yearOf(told("4weeks", "2027-01-08", "2026-12-07"), ["4weeks", "year"])).toBe("2026");
  // An older address with a step that is not offered: three weeks stood in for the week.
  expect(yearOf(told("week", "2027-01-15", "2026-12-28"), ["3weeks", "year"])).toBe("2027");
  // The year itself, and one that stood in for the weeks.
  expect(yearOf(told("year", "2027-01-15", "2026-01-01"), ["3weeks", "year"])).toBe("2026");
  expect(yearOf(told("3weeks", "2030-06-15", "2027-01-01"), ["3weeks", "year"])).toBe("2027");
});

test("a told place that opens as a year at another size shows the year of the open page that gets that size", () => {
  let seed = 2027;
  const random = (below: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * below);
  };
  const all = ["day", "week", "2weeks", "3weeks", "4weeks", "month", "year"] as const;
  const offers: TimeCalendarStep[][] = [
    ["3weeks", "year"],
    ["4weeks", "year"],
    ["2weeks", "4weeks", "year"],
    ["day", "year"],
  ];
  const rooms = [
    { width: 390, height: 844 },
    { width: 600, height: 820 },
    { width: 844, height: 390 },
    { width: 1440, height: 900 },
  ];
  let overNewYear = 0;
  for (let series = 0; series < 3000; series++) {
    const offer = { steps: offers[random(offers.length)]!, weekStart: random(2) as 0 | 1 };
    // Mostly told where the weeks have room.
    const [room, other] = [rooms[Math.max(random(8) - 4, 0) || 3]!, rooms[random(rooms.length)]!];
    // Close to New Year, where the first day and the chosen one can lie in two years.
    let told: TimeCalendarPlace = {
      step: all[random(all.length)]!,
      date: keyOfDay(dayOfKey(random(2) ? "2026-12-20" : "2027-12-20") + random(35)),
    };
    const page = calendarAt(told, { ...offer, onPlaceChange: (place) => (told = place) }, room);
    const { calendar, clock } = page;
    for (let deed = random(4); deed >= 0; deed--) {
      const choice = random(4);
      if (choice === 0) calendar.turn(random(2) ? 1 : -1);
      else if (choice === 1 && ["weeks", "phone"].includes(calendar.view())) calendar.roll(random(7) - 3);
      else if (choice === 2) calendar.choose(calendar.from() + random(calendar.visible().to - calendar.from()));
      else if (choice === 3) calendar.open(all[random(all.length)]!);
      clock.run(300);
    }
    clock.run(1000);
    const from = told.from;
    const place = { ...told };
    page.resize(other.width, other.height);
    const [view, open] = [calendar.view(), page.first()];
    dispose();
    if (view !== "year") continue;
    expect({ series, place, offer, room, other, first: calendarAt(place, offer, other).first() }).toEqual({
      series,
      place,
      offer,
      room,
      other,
      first: open,
    });
    dispose();
    if (from && from.slice(0, 4) !== open.slice(0, 4)) overNewYear++;
  }
  expect(overNewYear).toBeGreaterThan(50);
});

test("a calendar that was moved before anyone knew its size stays where it was moved to", () => {
  const place = { step: "3weeks", date: "2027-03-10", from: "2027-06-14" } as const;
  const { calendar, resize, first, day } = calendarAt(place, {}, { width: 0, height: 0 });
  calendar.goTo(dayOfKey("2027-09-22"));
  resize(390);
  expect([first(), day(), calendar.step()]).toEqual(["2027-08-30", "2027-09-22", "month"]);
});

test("a place that the application goes to brings its height and time along, also in a step that shows none", () => {
  const { calendar, clock, shown, setPlace } = calendarAt({ step: "week", date: "2027-03-17" });
  setPlace({ step: "week", date: "2027-03-17", hourHeight: 60, minute: 400 });
  expect([calendar.hourHeight(), calendar.minute, shown]).toEqual([60, 400, ["jump 2027-03-15"]]);
  setPlace({ step: "month", date: "2027-03-17", hourHeight: 80, minute: 300 });
  expect([calendar.hourHeight(), calendar.minute]).toEqual([80, 300]);
  // The same place again after someone rolled on.
  calendar.roll(5);
  clock.run(200);
  shown.length = 0;
  setPlace({ step: "month", date: "2027-03-17", hourHeight: 80, minute: 300 });
  expect(shown).toEqual(["jump 2027-03-01"]);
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
const answering = (step: TimeCalendarStep, wait: number, marks: boolean, loaded: TimeCalendarLoad[] = [], width = 1200) => {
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
  const page = calendarAt({ step, date: "2027-03-17" }, { onNeed }, width);
  // Only now, because the first asking needs a page that can answer.
  set(loaded);
  return { ...page, count };
};

test("however long an answer takes, no view gives up a request it still needs or asks for the same days twice", () => {
  const year: TimeCalendarLoad = { from: "2027-01-01", to: "2028-01-01", state: "loaded" };
  const wide = (["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"] as const).map((step) => ({ step, width: 1200 }));
  const phone = (["week", "month", "year", "list"] as const).map((step) => ({ step, width: 390 }));
  const seen = new Set<string>();
  for (const { step, width } of [...wide, ...phone]) {
    for (const wait of [50, 500, 5000, Infinity]) {
      for (const marks of [true, false]) {
        for (const loaded of step === "year" ? [[], [year]] : [[]]) {
          const { calendar, clock, count } = answering(step, wait, marks, loaded, width);
          seen.add(calendar.view());
          for (let time = 0; time < 50; time++) {
            // Another day in the same picture asks for nothing new.
            calendar.choose(dayOfKey("2027-03-17") + (time % 2));
            clock.run(400);
          }
          // The year itself, and once it is there the one on either side.
          const beside = step === "year" && (loaded.length > 0 || wait < Infinity) ? 2 : 0;
          const asked = beside + (loaded.length > 0 ? 0 : 1);
          const scene = { step, width, wait, marks, loaded };
          expect({ ...scene, ...count }).toEqual({ ...scene, asked, aborted: 0 });
          dispose();
        }
      }
    }
  }
  expect([...seen].sort()).toEqual(["hours", "list", "phone", "weeks", "year"]);
});

test("days on their way are not asked for again by a longer picture, and none of them says that it failed", () => {
  const { calendar, clock, asked, setLoad } = calendarAt({ step: "week", date: "2027-03-17" }, { load: [] });
  calendar.open("month");
  clock.run(200);
  calendar.open("year");
  clock.run(200);
  expect(asked.map(({ range }) => range)).toEqual([
    "2027-03-01 2027-04-05",
    "2027-01-25 2027-03-01",
    "2027-04-05 2027-05-17",
    "2027-01-01 2027-01-25",
    "2027-05-17 2028-01-01",
  ]);
  expect(asked.map(({ signal }) => signal.aborted)).not.toContain(true);
  calendar.open("week");
  // Someone tries again and the application only adds that the days are loading.
  const failed = { from: "2027-01-01", to: "2028-01-01", state: "failed" } as const;
  setLoad([failed]);
  expect(calendar.loading()).toBe("failed");
  calendar.retry();
  setLoad([failed, { from: "2027-03-15", to: "2027-03-22", state: "loading" }]);
  expect(calendar.loading()).toBe("loading");
  setLoad([failed]);
  expect(calendar.loading()).toBe("failed");
});

test("whatever someone opens while answers take their time or fail, no day is on its way twice", () => {
  let seed = 6937;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const steps = ["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"] as const;
  let requests = 0;
  for (let series = 0; series < 300; series++) {
    const marks = series % 2 === 0;
    let load: TimeCalendarLoad[] = [];
    const running = new Set<{ from: string; to: string }>();
    const twice: string[] = [];
    let page: ReturnType<typeof calendarAt> | undefined;
    // The first request comes while the calendar is still being made.
    const early: (() => void)[] = [];
    /** It says that days failed, though every one of them is on its way again. */
    const wrong: string[] = [];
    const look = () => {
      if (!marks || page!.calendar.loading() !== "failed") return;
      const { from, to } = page!.calendar.visible();
      const holds = (range: { from: string; to: string }, day: string) => day >= range.from && day < range.to;
      const days = Array.from({ length: to - from }, (_, at) => keyOfDay(from + at));
      const failed = days.filter((day) => load.some((range) => range.state === "failed" && holds(range, day)));
      if (!failed.some((day) => ![...running].some((range) => holds(range, day)))) wrong.push(`${days[0]} ${days.at(-1)}`);
    };
    const at = calendarAt(
      { step: "week", date: "2027-03-17" },
      {
        load: [],
        onNeed: ({ from, to }, signal) => {
          requests++;
          for (const other of running) if (from < other.to && other.from < to) twice.push(`${from} ${to} during ${other.from} ${other.to}`);
          const request = { from, to };
          running.add(request);
          const loading: TimeCalendarLoad = { from, to, state: "loading" };
          const set = (next: TimeCalendarLoad[]) => {
            load = next;
            page?.setLoad(next);
          };
          const drop = () => {
            running.delete(request);
            return load.filter((range) => range !== loading);
          };
          if (marks) set([...load, loading]);
          signal.addEventListener("abort", () => set(drop()));
          const fails = random() < 0.2;
          const answer = () => signal.aborted || set([...drop(), { from, to, state: fails ? "failed" : "loaded" }]);
          const wait = 100 + random() * 2000;
          if (page) page.clock.after(wait, answer);
          else early.push(() => at.clock.after(wait, answer));
        },
      },
    );
    page = at;
    for (const wait of early) wait();
    page.setLoad(load);
    for (let deed = 0; deed < 15; deed++) {
      const choice = random();
      if (choice < 0.6) page.calendar.open(steps[Math.floor(random() * steps.length)]!);
      else if (choice < 0.9) page.calendar.turn(random() < 0.5 ? -1 : 1);
      else page.calendar.retry();
      look();
      page.clock.run(random() * 800);
      look();
    }
    page.clock.run(20_000);
    expect({ series, twice, wrong, running: running.size }).toEqual({ series, twice: [], wrong: [], running: 0 });
    expect(["loaded", "failed"]).toContain(page.calendar.loading());
    dispose();
  }
  expect(requests).toBeGreaterThan(1500);
});

test("while the page hides the calendar it tells and asks for nothing, and then makes up for it once", () => {
  type Page = ReturnType<typeof calendarAt>;
  const changes: Record<string, (page: Page) => void> = {
    "another place": ({ setPlace }) => setPlace({ step: "month", date: "2028-09-20" }),
    "another place and back": ({ setPlace }) => {
      setPlace({ step: "month", date: "2028-09-20" });
      setPlace({ step: "list", date: "2027-03-10" });
    },
    "loaded days": ({ setLoad }) => setLoad([{ from: "2027-03-01", to: "2027-04-01", state: "loaded" }]),
    "loaded days of a year": ({ setPlace, setLoad }) => {
      setPlace({ step: "year", date: "2027-03-10" });
      setLoad([{ from: "2027-01-01", to: "2028-01-01", state: "loaded" }]);
    },
    "a newer time on another day": ({ setNow }) => setNow("2027-03-12T10:00:00Z"),
    midnight: ({ clock }) => clock.run(16 * 3_600_000),
    "other steps": ({ setPlace, setInputs }) => {
      setPlace({ step: "week", date: "2027-03-10" });
      setInputs({ steps: ["month", "year"] });
    },
    "another time zone": ({ setInputs }) => setInputs({ timeZone: "Pacific/Kiritimati" }),
    "another start of the week": ({ setPlace, setInputs }) => {
      setPlace({ step: "week", date: "2027-03-10" });
      setInputs({ weekStart: 0 });
    },
  };
  const range = ({ range }: { range: string }) => range;
  for (const [name, change] of Object.entries(changes)) {
    const run = (hides: boolean) => {
      const page = calendarAt({ step: "list", date: "2027-03-10" }, { load: [] });
      page.heard.length = 0;
      page.asked.length = 0;
      if (hides) page.hide(true);
      change(page);
      page.clock.run(1000);
      if (hides) {
        expect({ name, heard: page.heard, asked: page.asked }).toEqual({ name, heard: [], asked: [] });
        page.hide(false);
      }
      page.clock.run(1000);
      const result = { name, first: page.first(), heard: [...page.heard], asked: page.asked.map(range) };
      dispose();
      return result;
    };
    // The same as if it had shown all the time.
    expect(run(true)).toEqual(run(false));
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

test("copies of the events in a store, and its loaded days and place themselves, count when it changes in place", () => {
  type Stored = Omit<TimeCalendarEvent, "lines"> & { lines?: string[] };
  type Shape = { events: Stored[]; load: TimeCalendarLoad[]; place: TimeCalendarPlace };
  const event = (id: string, more: Partial<Stored> = {}): Stored => ({
    id,
    title: id,
    start: "2027-03-10T09:00",
    kind: "task",
    done: false,
    color: "#aa0000",
    lines: ["Hall 1"],
    ...more,
  });
  const [store, setStore] = createStore<Shape>({
    events: [event("a"), event("b")],
    load: [{ from: "2027-02-01", to: "2027-05-01", state: "loading" }],
    place: { step: "week", date: "2027-03-10" },
  });
  const { calendar, clock, asked, heard, first, setLoad } = calendarAt(store.place, { load: [] }, 1200, () =>
    // What the contract asks for, because the calendar compares events by their objects.
    store.events.map((event) => ({ ...event, lines: [...(event.lines ?? [])] })),
  );
  setLoad(store.load);
  clock.run(3_600_000);
  const day = dayOfKey("2027-03-10");
  const seen = () =>
    calendar
      .index()
      .week(day)
      .map(({ id, title, from, event }) => [id, title, (from / 60) % 24, event.color, event.done]);
  const b = calendar.index().get("b");
  let week = calendar.index().week(day);
  const changed = (more: Partial<Stored>) => {
    setStore("events", 0, more);
    // Another array of the week is what makes a view draw it again.
    expect(calendar.index().week(day)).not.toBe(week);
    expect(calendar.index().get("b")).toBe(b);
    week = calendar.index().week(day);
    return seen()[0];
  };
  expect(changed({ title: "a2" })).toEqual(["a", "a2", 9, "#aa0000", false]);
  expect(changed({ color: "#00aa00" })).toEqual(["a", "a2", 9, "#00aa00", false]);
  expect(changed({ done: true })).toEqual(["a", "a2", 9, "#00aa00", true]);
  expect(changed({ start: "2027-03-10T08:00" })).toEqual(["a", "a2", 8, "#00aa00", true]);
  // `reconcile` keeps the list and changes what is in it.
  setStore("events", reconcile([event("a", { start: "2027-03-10T08:00", lines: ["Hall 2"] }), event("b")], { key: "id" }));
  expect(calendar.index().get("a")!.event.lines).toEqual(["Hall 2"]);
  expect(calendar.index().week(day)).not.toBe(week);
  // Another day, and the way a list from the server is put into a store.
  setStore("events", reconcile([event("a", { start: "2027-03-17T11:00" }), event("b")], { key: "id" }));
  expect([seen().length, calendar.index().week(dayOfKey("2027-03-17"))[0]!.id]).toEqual([1, "a"]);
  setStore("events", (events) => events.filter(({ id }) => id !== "a"));
  expect([calendar.index().get("a"), calendar.index().all.length]).toEqual([undefined, 1]);

  expect([calendar.loading(), asked.length]).toEqual(["loading", 1]);
  setStore("load", 0, "state", "loaded");
  expect(calendar.loading()).toBe("loaded");
  // Fewer days are there than before, so it asks for the rest.
  setStore("load", 0, "to", "2027-03-15");
  clock.run(200);
  expect(asked.at(-1)!.range).toBe("2027-03-15 2027-03-29");

  heard.length = 0;
  setStore("place", { date: "2027-05-05", go: 1 });
  clock.run(200);
  expect([first(), heard]).toEqual(["2027-05-03", ["shows 2027-05-03 2027-05-10"]]);
});

test("everything given again as new objects with the same contents asks for nothing, tells nothing and draws nothing", () => {
  for (const step of ["day", "week", "3weeks", "month", "year", "list"] as const) {
    const events = (): TimeCalendarEvent[] => [{ id: "a", title: "A", start: new Date("2027-03-10T09:00Z"), lines: ["Hall 2"] }];
    // Some days are missing, so there are requests that could start again.
    const load = (): TimeCalendarLoad[] => [{ from: "2027-03-08", to: "2027-03-12", state: "loaded" }];
    const place = (): TimeCalendarPlace => ({ step, date: "2027-03-10" });
    const page = calendarAt(place(), { events: events(), load: load() });
    page.setNow(new Date("2027-03-10T09:24:00Z"));
    page.clock.run(3_600_000);
    // As a view does it: it reads its week again after every change, and only another array draws it again.
    const [week, end] = createRoot((end) => [createMemo(() => page.calendar.index().week(dayOfKey("2027-03-10"))), end] as const);
    const seen = () => {
      const { calendar } = page;
      const picture = [week(), calendar.lens(), calendar.words(), calendar.offered(), calendar.visible()];
      return [...picture, calendar.now(), page.asked.length, page.heard.length, page.shown.length];
    };
    const before = seen();
    expect(page.asked.length).toBeGreaterThan(0);
    for (let time = 0; time < 5; time++) {
      page.setNow(new Date("2027-03-10T09:24:00Z"));
      page.giveBack(place());
      page.setEvents(events());
      page.setLoad(load());
      page.setInputs({
        steps: ["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"],
        timeZone: "Europe/Berlin",
        weekStart: 1,
        times: true,
      });
      page.clock.run(1000);
    }
    expect({ step, same: seen().map((value, at) => value === before[at]) }).toEqual({ step, same: before.map(() => true) });
    expect(page.asked.map(({ signal }) => signal.aborted)).not.toContain(true);
    end();
    dispose();
  }
});

test("the same steps, times and start of the week given again in every frame do not stop a glide or hold back what is told", () => {
  const { calendar, clock, heard, asked, shown, setInputs, first } = calendarAt({ step: "week", date: "2027-03-17" }, { load: [] });
  heard.length = 0;
  calendar.turn(1);
  for (let frame = 0; frame < 15; frame++) {
    setInputs({ steps: ["day", "week", "month", "year"], times: true, weekStart: 1 });
    // The view still glides past the week it comes from, which is not where the calendar stands.
    calendar.arrive(dayOfKey("2027-03-15"));
    expect(first()).toBe("2027-03-22");
    clock.run(16);
  }
  expect([shown, heard]).toEqual([["glide 2027-03-22"], ["replace week 2027-03-24", "shows 2027-03-22 2027-03-29"]]);
  expect(asked.length).toBe(2);
});

test("another start of the week, other steps and days without times keep the day in the picture and load what it needs", () => {
  const steps = ["week", "month", "year"] as const;
  const at = (step: TimeCalendarStep, date: string, inputs: Partial<TimeCalendarProps>) => {
    const page = calendarAt({ step, date }, { load: [] });
    page.clock.run(3_600_000);
    page.heard.length = 0;
    page.setInputs(inputs);
    page.clock.run(200);
    const seen = [page.calendar.step(), page.calendar.view(), page.first(), page.day(), ...page.heard];
    page.clock.run(1000);
    // No day twice: another week can miss some on both sides of the days that are on their way.
    const ranges = page.asked.map(({ range }) => range.split(" ") as [string, string]).sort();
    for (const [index, [from]] of ranges.entries()) if (index > 0) expect(from >= ranges[index - 1]![1]).toBe(true);
    dispose();
    return seen;
  };
  // The Sunday is the last day of one week and the first of the next.
  expect(at("week", "2027-03-21", { weekStart: 0 })).toEqual(["week", "hours", "2027-03-21", "2027-03-21", "shows 2027-03-21 2027-03-28"]);
  // The 1st of August 2027 is a Sunday.
  expect(at("month", "2027-08-10", { weekStart: 0 })).toEqual([
    "month",
    "weeks",
    "2027-08-01",
    "2027-08-10",
    "shows 2027-08-01 2027-09-12",
  ]);
  expect(at("3weeks", "2027-04-14", { steps }).slice(0, 4)).toEqual(["month", "weeks", "2027-03-29", "2027-04-14"]);
  expect(at("day", "2027-03-17", { steps })).toEqual(["week", "hours", "2027-03-15", "2027-03-17", "shows 2027-03-15 2027-03-22"]);
  expect(at("week", "2027-03-17", { times: false }).slice(0, 4)).toEqual(["week", "weeks", "2027-03-15", "2027-03-17"]);
  expect(at("year", "2027-03-17", { weekStart: 0, steps, times: false })).toEqual(["year", "year", "2027-01-01", "2027-03-17"]);
});

/** The time on the calendar's clock, with its day. */
const timeOf = (calendar: Calendar) => {
  const minute = Math.floor(calendar.now() % 1440);
  return `${keyOfDay(calendar.today())} ${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
};

test("a newer time of the server counts from the moment it comes, and the same one again changes nothing", () => {
  const { calendar, clock, setNow } = calendarAt({ step: "week", date: "2027-03-10" });
  clock.run(3_600_000);
  expect(timeOf(calendar)).toBe("2027-03-10 11:24");
  setNow("2027-03-10T10:24:10Z");
  expect(timeOf(calendar)).toBe("2027-03-10 11:24");
  clock.run(600_000);
  expect(timeOf(calendar)).toBe("2027-03-10 11:34");
  setNow(new Date("2027-03-10T10:40:30Z"));
  expect(timeOf(calendar)).toBe("2027-03-10 11:40");
  clock.run(600_000);
  setNow(new Date("2027-03-10T10:40:30Z"));
  expect(timeOf(calendar)).toBe("2027-03-10 11:50");
  // The same `Date` changed in place, and after it a new one with that time.
  const own = new Date("2027-03-10T10:50:30Z");
  setNow(own);
  own.setTime(Date.parse("2027-03-10T11:20:30Z"));
  setNow(own);
  expect(timeOf(calendar)).toBe("2027-03-10 12:20");
  setNow(new Date("2027-03-10T10:50:30Z"));
  expect(timeOf(calendar)).toBe("2027-03-10 11:50");
  // While the computer sleeps no timer runs, and the first one afterwards has the right time.
  clock.sleep(8 * 3_600_000);
  clock.run(20_000);
  expect(timeOf(calendar)).toBe("2027-03-10 19:50");
});

test("the time goes on over midnight and over both changes of the clocks, also from a newer time", () => {
  for (const [given, before, after] of [
    ["2027-03-10T22:40:30Z", "2027-03-10 23:50", "2027-03-11 0:10"],
    ["2027-03-28T00:40:30Z", "2027-03-28 1:50", "2027-03-28 3:10"],
    ["2027-10-31T00:40:30Z", "2027-10-31 2:50", "2027-10-31 2:10"],
  ] as const) {
    const { calendar, clock, setNow } = calendarAt({ step: "week", date: "2027-03-10" });
    clock.run(3_600_000);
    setNow(given);
    clock.run(600_000);
    expect(timeOf(calendar)).toBe(before);
    clock.run(1_200_000);
    expect(timeOf(calendar)).toBe(after);
    dispose();
  }
});

test("the list begins with the new day after midnight, tells its days and loads them", () => {
  const { calendar, clock, asked, heard, first, setNow } = calendarAt({ step: "list", date: "2027-03-10" }, { load: [] });
  clock.run(1000);
  expect(asked.map(({ range }) => range)).toEqual(["2027-03-10 2027-05-05"]);
  heard.length = 0;
  setNow("2027-03-10T22:59:50Z");
  clock.run(21_000);
  expect([first(), calendar.view(), heard, asked.at(-1)!.range]).toEqual([
    "2027-03-11",
    "list",
    ["shows 2027-03-11 2027-05-06"],
    "2027-05-05 2027-05-06",
  ]);
});

test("a list that came from outside goes back to the step before it as well", () => {
  const { calendar, setPlace } = calendarAt({ step: "month", date: "2027-04-14" });
  setPlace({ step: "3weeks", date: "2027-04-14" });
  setPlace({ step: "list", date: "2027-04-14" });
  expect([calendar.view(), calendar.before()]).toEqual(["list", "3weeks"]);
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
