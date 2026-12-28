import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { createDomTestHarness, type DomTestHarness } from "../../../test/dom";
import { manualClock } from "../../../test/manual-clock";
import type { Calendar } from "./calendar";
import { type Day, dayOfKey, keyOfDay, startOfWeek } from "./days";
import type { ViewName } from "./steps";
import type { TimeCalendarPlace, TimeCalendarProps, TimeCalendarStep } from "./types";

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

type Room = { width: number; height: number };
type Shape = Pick<TimeCalendarProps, "steps" | "times" | "weekStart">;
const ROOMY: Room = { width: 1440, height: 900 };
/** The calendar draws every picture, or only the band of weeks, as long as the others are missing. */
type Draws = (view: ViewName) => boolean;
const onlyWeeks: Draws = (view) => view === "weeks";

/** A calendar that shows one place after the other, without a picture. `onPlaceChange` hears what it tells. */
const calendarAt = (
  place: TimeCalendarPlace,
  { room = ROOMY, draws, onPlaceChange, ...shape }: Shape & Pick<TimeCalendarProps, "onPlaceChange"> & { room?: Room; draws?: Draws } = {},
) => {
  const clock = manualClock();
  // Setting the same object again reads the place again, as it does when something else changes beside it.
  const [given, setPlace] = createSignal(place, { equals: false });
  let jumps = 0;
  let calendar!: Calendar;
  createRoot((end) => {
    dispose = end;
    calendar = createCalendar(
      {
        ...shape,
        events: [],
        timeZone: "Europe/Berlin",
        now: "2027-03-10T09:24:00Z",
        onPlaceChange,
        get place() {
          return given();
        },
      },
      clock,
      draws,
    );
  });
  calendar.attach({
    show: (how) => {
      if (how === "jump") jumps++;
    },
    spotAt: () => undefined,
    rectOf: () => undefined,
    rollAt: () => false,
    reveal: () => {},
    finish: () => {},
  });
  const resize = ({ width, height }: Room) => measureCalendar(calendar, { width, height, head: 56 }, () => 56);
  resize(room);
  clock.run(200);
  const picture = () => ({ view: calendar.view(), step: calendar.step(), from: keyOfDay(calendar.from()), day: keyOfDay(calendar.day()) });
  const shows = (day: Day) => day >= calendar.visible().from && day < calendar.visible().to;
  const hours = () => ({ height: calendar.hourHeight(), minute: calendar.minute });
  /** Someone scrolls the hours. */
  const scroll = (minute: number) => {
    calendar.minute = minute;
    calendar.touch();
  };
  return { calendar, clock, given, setPlace, resize, picture, hours, scroll, shows, jumps: () => jumps };
};

/** The same numbers in every run. */
const randomOf = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
};
const STEPS = ["day", "week", "2weeks", "3weeks", "4weeks", "month", "year", "list"] as const;
const WEEKS = ["weeks", "phone"];

/** The ways an application gives a place back: as told, with something of its own, rounded, or with less in it. */
const WAYS: Record<string, (place: TimeCalendarPlace) => TimeCalendarPlace> = {
  "as told": (place) => ({ ...place }),
  "a height of its own": (place) => ({ ...place, hourHeight: 70 }),
  "a time of its own": (place) => ({ ...place, minute: 480 }),
  rounded: ({ minute, ...place }) => ({ ...place, ...(minute !== undefined && { minute: Math.round(minute / 60) * 60 }) }),
  "only the days": ({ step, date, from }) => ({ step, date, from }),
};

test("a person who pages on stays there, however late and in whatever way the application gives each place back", () => {
  for (const [way, given] of Object.entries(WAYS)) {
    for (const late of [0, 100, 300, 500, 3000]) {
      for (const step of ["week", "month"] as const) {
        const page = calendarAt(
          { step, date: "2027-03-17" },
          { onPlaceChange: (place) => page.clock.after(late, () => page.setPlace(given(place))) },
        );
        for (let click = 0; click < 4; click++) {
          page.calendar.turn(1);
          const { from } = page.picture();
          page.clock.run(250);
          expect({ way, late, step, from: page.picture().from }).toEqual({ way, late, step, from });
        }
        page.clock.run(5000);
        expect({ way, late, step, from: page.picture().from }).toEqual({
          way,
          late,
          step,
          from: { week: "2027-04-12", month: "2027-06-28" }[step],
        });
        dispose();
      }
    }
  }
});

test("the unchanged place that is read again moves nothing, as the same object or a new one, also with the `go` it came with", () => {
  for (const copies of [false, true]) {
    for (const go of [undefined, 7]) {
      // The events of each week arrive after 200 ms and lie in one signal with the place, which stays the first one.
      const start: TimeCalendarPlace = { step: "week", date: "2027-03-15", go };
      const page = calendarAt(start, {
        onPlaceChange: () => page.clock.after(200, () => page.setPlace(copies ? { ...start } : start)),
      });
      for (let click = 0; click < 3; click++) {
        page.calendar.turn(1);
        page.clock.run(1000);
      }
      expect({ copies, go, from: page.picture().from }).toEqual({ copies, go, from: "2027-04-05" });
      dispose();
    }
  }
});

test("heights and times that come back late or in another order never move the hours, nor do new ones without `go`", () => {
  const told: TimeCalendarPlace[] = [];
  const { calendar, clock, setPlace, scroll, hours, jumps } = calendarAt(
    { step: "week", date: "2027-03-17", minute: 480 },
    { onPlaceChange: (place) => told.push(place) },
  );
  for (const minute of [406, 0, 406]) {
    scroll(minute);
    clock.run(1000);
  }
  expect(told.map(({ minute }) => minute)).toEqual([406, 0, 406]);
  for (const place of [told[0]!, told[2]!, told[1]!, { ...told[2]!, hourHeight: 90, minute: 300 }]) {
    setPlace({ ...place });
    expect([hours(), jumps()]).toEqual([{ height: 52, minute: 406 }, 0]);
  }
  calendar.open("month");
  clock.run(1000);
  // Nor do they wait for the hours in another step.
  setPlace({ step: "month", date: "2027-03-17", hourHeight: 90, minute: 300 });
  calendar.open("week");
  expect([hours(), jumps()]).toEqual([{ height: 52, minute: 406 }, 0]);
  setPlace({ step: "week", date: "2027-03-17", hourHeight: 90, minute: 300, go: 1 });
  expect([hours(), jumps()]).toEqual([{ height: 90, minute: 300 }, 1]);
});

test("the last days with a new height or time move nothing, however late the application gives the days back", () => {
  for (const late of [300, 1000, 3000]) {
    for (const deed of ["height", "scroll"] as const) {
      const start = { step: "week", date: "2027-03-17", hourHeight: 52, minute: 480 } as const;
      let days: TimeCalendarPlace = start;
      let hours: Pick<TimeCalendarPlace, "hourHeight" | "minute"> = { hourHeight: 52, minute: 480 };
      const page = calendarAt(start, {
        // It has the height and the time at once and saves the days first.
        onPlaceChange: ({ hourHeight, minute, ...rest }) => {
          hours = { hourHeight, minute };
          page.setPlace({ ...days, ...hours });
          page.clock.after(late, () => {
            days = rest;
            page.setPlace({ ...days, ...hours });
          });
        },
      });
      page.calendar.turn(1);
      page.clock.run(200);
      if (deed === "height") page.calendar.setHourHeight(80);
      else page.scroll(600);
      for (let step = 0; step < 50; step++) {
        page.clock.run(100);
        expect({ late, deed, from: page.picture().from }).toEqual({ late, deed, from: "2027-03-22" });
      }
      expect(page.hours()).toEqual(deed === "height" ? { height: 80, minute: 480 } : { height: 52, minute: 600 });
      dispose();
    }
  }
});

test("rounded times that overtake each other move nothing, also when the first place had no time", () => {
  const { calendar, clock, setPlace, scroll, picture } = calendarAt({ step: "week", date: "2027-04-03" }, { onPlaceChange: () => {} });
  calendar.turn(1);
  clock.run(1000);
  scroll(520);
  clock.run(1000);
  calendar.turn(1);
  clock.run(1000);
  const days = { step: "week", date: "2027-04-10", hourHeight: 52 } as const;
  for (const place of [{ ...days, minute: 540 }, days]) {
    setPlace(place);
    expect({ place, from: picture().from }).toEqual({ place, from: "2027-04-12" });
  }
});

test("Back with a new `go` moves at the first press, in whatever way and however often the places came back", () => {
  for (const [way, given] of Object.entries(WAYS)) {
    for (const scrolls of [0, 1, 2, 5]) {
      const page = calendarAt(
        { step: "week", date: "2027-03-17", minute: 480 },
        { onPlaceChange: (place) => page.clock.after(100, () => page.setPlace(given(place))) },
      );
      page.calendar.turn(1);
      page.clock.run(1000);
      for (let count = 1; count <= scrolls; count++) {
        page.scroll(480 + count * 7);
        page.clock.run(1000);
      }
      const back = page.given();
      page.calendar.turn(1);
      page.clock.run(1000);
      page.setPlace({ ...back, go: 1 });
      expect({ way, scrolls, from: page.picture().from }).toEqual({ way, scrolls, from: "2027-03-22" });
      dispose();
    }
  }
});

test("a month that was told twice is there again with a new `go`, whichever answers came before", () => {
  const months = () => {
    const told: TimeCalendarPlace[] = [];
    return { told, ...calendarAt({ step: "month", date: "2027-01-10" }, { draws: onlyWeeks, onPlaceChange: (place) => told.push(place) }) };
  };
  const twice = months();
  for (const date of ["2027-02-01", "2027-03-10", "2027-02-01"]) {
    twice.calendar.goTo(dayOfKey(date));
    twice.clock.run(1000);
  }
  for (const at of [0, 2, 1]) twice.setPlace({ ...twice.told[at]! });
  twice.setPlace({ step: "month", date: "2027-06-15", go: 1 });
  expect(twice.picture().from).toBe("2027-05-31");
  twice.setPlace({ step: "month", date: "2027-02-01", go: 2 });
  expect(twice.picture().from).toBe("2027-02-01");
  dispose();

  // The application chooses a month itself while the first answer is still on its way.
  const between = months();
  between.calendar.turn(1);
  between.clock.run(1000);
  between.setPlace({ step: "month", date: "2027-03-10", go: 1 });
  between.calendar.goTo(dayOfKey("2027-02-01"));
  between.clock.run(1000);
  for (const place of between.told) between.setPlace({ ...place });
  between.setPlace({ step: "month", date: "2027-06-15", go: 2 });
  between.setPlace({ ...between.told[0]!, go: 3 });
  expect(between.picture().from).toBe("2027-02-01");
});

test("a place that the application chooses itself moves the calendar with a new `go`, also the very same one", () => {
  const { calendar, clock, setPlace, picture } = calendarAt({ step: "week", date: "2027-03-10", go: 3 }, { onPlaceChange: () => {} });
  calendar.open("month");
  clock.run(1000);
  // Without a higher one it is a place like any other.
  for (const go of [undefined, 1, 3]) {
    setPlace({ step: "week", date: "2027-03-10", go });
    expect({ go, step: picture().step }).toEqual({ go, step: "month" });
  }
  setPlace({ step: "week", date: "2027-03-10", go: 4 });
  expect(picture()).toEqual({ view: "hours", step: "week", from: "2027-03-08", day: "2027-03-10" });
  dispose();

  const rolled = calendarAt({ step: "year", date: "2027-03-10" }, { onPlaceChange: () => {} });
  rolled.calendar.open("month");
  rolled.clock.run(1000);
  rolled.calendar.roll(30);
  rolled.clock.run(1000);
  expect(rolled.picture().from).toBe("2027-09-27");
  rolled.setPlace({ step: "month", date: "2027-03-10", go: 1 });
  expect(rolled.picture().from).toBe("2027-03-01");
});

test("whatever place comes back at whatever time, only one with a higher `go` moves the calendar, and that one always does", () => {
  const random = randomOf(6956);
  const seen = { back: 0, changed: 0, old: 0, higher: 0, same: 0, hours: 0 };
  for (let series = 0; series < 1500; series++) {
    const draws = series % 2 ? onlyWeeks : undefined;
    const start = {
      step: STEPS[random(STEPS.length)]!,
      date: keyOfDay(dayOfKey("2027-03-10") + random(60) - 30),
      go: random(2) ? random(5) : undefined,
    };
    /** Everything the application ever knew, and the highest number it gave. */
    const known: TimeCalendarPlace[] = [start];
    let highest = start.go ?? -1;
    const log: string[] = [];
    const page = calendarAt(start, {
      draws,
      onPlaceChange: (place) => {
        expect(place).not.toHaveProperty("go");
        known.push(place);
      },
    });
    const { calendar, clock, setPlace } = page;
    const looks = () => ({ ...page.picture(), ...page.hours(), jumps: page.jumps() });
    const any = <T>(values: readonly T[]): T => values[random(values.length)]!;
    /** One of the known places, changed in any way or not at all. */
    const changed = (): TimeCalendarPlace => {
      const place = { ...any(known) };
      if (random(2)) return place;
      seen.changed++;
      if (random(3) === 0) place.hourHeight = any([undefined, 40, 70, 90]);
      if (random(3) === 0) place.minute = any([undefined, 0, 300, 480]);
      if (random(4) === 0) place.from = any([undefined, "2027-01-04", "2027-05-31"]);
      if (random(4) === 0) place.date = keyOfDay(dayOfKey("2027-01-01") + random(400));
      if (random(4) === 0) place.step = any(STEPS);
      return place;
    };
    for (let deed = 0; deed < 16; deed++) {
      const choice = random(16);
      if (choice < 3) calendar.turn(random(2) ? 1 : -1);
      else if (choice < 4 && WEEKS.includes(calendar.view())) calendar.roll(random(13) - 6);
      else if (choice < 6) calendar.open(any(STEPS));
      else if (choice === 6) calendar.setHourHeight(40 + random(4) * 10);
      else if (choice === 7) {
        page.scroll(random(4) * 200);
        if (calendar.view() === "hours") seen.hours++;
      } else if (choice < 14) {
        const go = random(2) && highest >= 0 ? random(highest + 1) : undefined;
        const place = { ...changed(), go };
        const before = looks();
        // Now and then the same object is read again, as it is when something else changes beside it.
        setPlace(random(4) ? place : page.given());
        log.push(`back ${JSON.stringify(page.given())}`);
        expect({ series, log, ...looks() }).toEqual({ series, log, ...before });
        seen.back++;
        if (go !== undefined) seen.old++;
      } else {
        const same = random(3) === 0;
        highest += 1 + random(3);
        const place = { ...(same ? page.given() : changed()), go: highest };
        const { height, minute, jumps } = looks();
        setPlace(place);
        log.push(`go ${JSON.stringify(place)}`);
        known.push(place);
        const hours = { height: place.hourHeight ?? height, minute: place.minute ?? minute };
        expect({ series, log, ...looks() }).toEqual({ series, log, ...createFresh(place, { draws }), ...hours, jumps: jumps + 1 });
        seen.higher++;
        if (same) seen.same++;
      }
      log.push(`${choice} ${page.picture().step} ${page.picture().from}`);
      clock.run(any([0, 30, 200, 600]));
    }
    dispose();
  }
  for (const count of Object.values(seen)) expect(count).toBeGreaterThan(200);
}, 60_000);

/** The picture of a new page with this place. It leaves the page of the test alone. */
const createFresh = (place: TimeCalendarPlace, options: Parameters<typeof calendarAt>[1] = {}) => {
  const others = dispose;
  const picture = calendarAt(place, options).picture();
  dispose();
  dispose = others;
  return picture;
};

test("the day that was chosen and in the picture is in it again when fewer weeks fit", () => {
  let told: TimeCalendarPlace = { step: "month", date: "2027-04-08" };
  const page = calendarAt(told, { onPlaceChange: (place) => (told = place) });
  page.calendar.roll(-4);
  page.clock.run(1000);
  expect(told).toEqual({ step: "month", date: "2027-04-08", from: "2027-03-01" });
  dispose();
  const low = { width: 1126, height: 480 };
  expect(createFresh(told, { room: low })).toEqual({ view: "weeks", step: "month", from: "2027-03-15", day: "2027-04-08" });
  // Someone rolled on at the low page until the day was gone, so it is not brought back.
  const rolled = calendarAt({ step: "month", date: "2027-04-08" }, { room: low, onPlaceChange: (place) => (told = place) });
  rolled.calendar.roll(-3);
  rolled.clock.run(1000);
  const there = rolled.picture();
  expect([there.from, rolled.shows(dayOfKey("2027-04-08"))]).toEqual(["2027-03-08", false]);
  dispose();
  expect(createFresh(told, { room: low })).toEqual(there);
});

test("told weeks keep the chosen day also when a week or a day stands in for them", () => {
  const weeks: TimeCalendarStep[] = ["day", "week", "2weeks", "3weeks", "4weeks", "year"];
  const told = { step: "3weeks", date: "2027-01-15", from: "2026-12-28" } as const;
  for (const room of [
    { width: 700, height: 900 },
    { width: 390, height: 844 },
  ]) {
    expect(createFresh(told, { steps: weeks, room })).toMatchObject({ step: "week", from: "2027-01-11", day: "2027-01-15" });
  }
  const day = { step: "3weeks", date: "2027-05-20", from: "2027-05-10" } as const;
  expect(createFresh(day, { steps: ["day", "3weeks", "year"], room: { width: 700, height: 900 } })).toMatchObject({
    step: "day",
    from: "2027-05-20",
  });
});

test("a told place opens at any size like the open page that gets it, with every set of steps and around New Year", () => {
  const random = randomOf(10_956);
  const rooms: Room[] = [
    ROOMY,
    { width: 1126, height: 480 },
    { width: 844, height: 390 },
    { width: 844, height: 300 },
    { width: 700, height: 900 },
    { width: 600, height: 900 },
    { width: 600, height: 420 },
    { width: 390, height: 844 },
  ];
  const seen = { same: 0, fewer: 0, instead: 0, away: 0, year: 0 };
  for (let series = 0; series < 6000; series++) {
    const steps = STEPS.filter((step) => step !== "list" && random(2) === 0 && (step !== "month" || random(2) === 0));
    const shape = {
      steps: steps.length > 0 ? steps : undefined,
      times: random(4) > 0,
      weekStart: random(2) as 0 | 1,
      draws: series % 3 === 0 ? onlyWeeks : undefined,
    };
    const [room, other] = [rooms[Math.max(0, random(14) - 6)]!, rooms[random(rooms.length)]!];
    let told: TimeCalendarPlace = {
      step: STEPS[random(STEPS.length - 1)]!,
      date: keyOfDay(dayOfKey(random(2) ? "2026-12-15" : "2027-12-15") + random(45)),
    };
    const page = calendarAt(told, { ...shape, room, onPlaceChange: (place) => (told = place) });
    const { calendar, clock } = page;
    for (let deed = random(5); deed > 0; deed--) {
      const choice = random(6);
      if (choice < 2) calendar.turn(random(2) ? 1 : -1);
      else if (choice < 4 && WEEKS.includes(calendar.view())) calendar.roll(random(9) - 4);
      else if (choice === 4) calendar.choose(calendar.from() + random(calendar.visible().to - calendar.from()));
      else calendar.open(STEPS[random(STEPS.length - 1)]!);
      clock.run(300);
    }
    clock.run(1000);
    const [before, day, place] = [page.picture(), calendar.day(), { ...told }];
    const held = page.shows(day);
    page.resize(other);
    const resized = page.picture();
    dispose();
    const scene = { series, ...shape, room, other, place, before };
    expect({ ...scene, ...createFresh(place, { ...shape, room }) }).toEqual({ ...scene, ...before });
    seen.same++;
    const page2 = calendarAt(place, { ...shape, room: other });
    const [opened, shows] = [page2.picture(), page2.shows(day)];
    dispose();
    if (opened.view === "year") {
      expect({ ...scene, from: opened.from }).toEqual({ ...scene, from: resized.from });
      seen.year++;
      continue;
    }
    if (held) expect({ ...scene, opened, shows }).toEqual({ ...scene, opened, shows: true });
    if (!held && before.view !== "year") {
      // The person had moved on: the first day they saw is the first one again.
      expect({ ...scene, from: opened.from }).toEqual({
        ...scene,
        from: opened.step === "day" ? before.from : keyOfDay(startOfWeek(dayOfKey(before.from), shape.weekStart)),
      });
      seen.away++;
    }
    // A week or a day that stands in for weeks is the one the open page shows.
    const alone = opened.step === "week" || opened.step === "day";
    if (held && alone && opened.step !== before.step) {
      expect({ ...scene, from: opened.from }).toEqual({ ...scene, from: resized.from });
      seen.instead++;
    }
    if (held && opened.step === before.step && opened.from !== before.from) seen.fewer++;
  }
  expect(seen.same).toBe(6000);
  for (const count of [seen.fewer, seen.instead, seen.away, seen.year]) expect(count).toBeGreaterThan(50);
}, 60_000);
