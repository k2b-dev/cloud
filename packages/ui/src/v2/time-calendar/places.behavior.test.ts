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

test("a person who pages on stays there, however late the application gives each place back", () => {
  for (const late of [0, 100, 300, 500, 3000]) {
    for (const step of ["week", "month"] as const) {
      const page = calendarAt(
        { step, date: "2027-03-17" },
        { onPlaceChange: (place) => page.clock.after(late, () => page.setPlace({ ...place })) },
      );
      const passed: string[] = [];
      for (let click = 0; click < 4; click++) {
        page.calendar.turn(1);
        passed.push(page.picture().from);
        page.clock.run(250);
        expect({ late, step, from: page.picture().from }).toEqual({ late, step, from: passed.at(-1)! });
      }
      page.clock.run(5000);
      expect({ late, step, from: page.picture().from }).toEqual({ late, step, from: { week: "2027-04-12", month: "2027-06-28" }[step] });
      dispose();
    }
  }
});

test("the unchanged place that is read again moves nothing, also as a new object and while other answers are late", () => {
  for (const copies of [false, true]) {
    const again = (place: TimeCalendarPlace) => (copies ? { ...place } : place);
    // The events of each week arrive after 200 ms and lie in one signal with the place, which stays the first one.
    const start: TimeCalendarPlace = { step: "week", date: "2027-03-15" };
    const events = calendarAt(start, { onPlaceChange: () => events.clock.after(200, () => events.setPlace(again(start))) });
    for (let click = 0; click < 3; click++) {
      events.calendar.turn(1);
      events.clock.run(1000);
    }
    expect({ copies, from: events.picture().from }).toEqual({ copies, from: "2027-04-05" });
    dispose();

    // Each place comes back after 300 ms, and the one before it is read once more in between.
    const late = calendarAt(start, { onPlaceChange: (place) => late.clock.after(300, () => late.setPlace({ ...place })) });
    late.calendar.turn(1);
    late.clock.run(1000);
    late.calendar.turn(1);
    late.clock.run(250);
    late.setPlace(again(late.given()));
    expect({ copies, from: late.picture().from }).toEqual({ copies, from: "2027-03-29" });
    late.clock.run(1000);
    expect({ copies, from: late.picture().from }).toEqual({ copies, from: "2027-03-29" });
    dispose();
  }
});

test("heights and times that come back in another order never move the hours", () => {
  const told: TimeCalendarPlace[] = [];
  const { calendar, clock, setPlace, scroll, jumps } = calendarAt(
    { step: "week", date: "2027-03-17", minute: 480 },
    { onPlaceChange: (place) => told.push(place) },
  );
  for (const minute of [406, 0, 406]) {
    scroll(minute);
    clock.run(1000);
  }
  expect(told.map(({ minute }) => minute)).toEqual([406, 0, 406]);
  for (const at of [0, 2, 1]) {
    setPlace({ ...told[at]! });
    expect({ at, minute: calendar.minute, jumps: jumps() }).toEqual({ at, minute: 406, jumps: 0 });
  }
});

test("an application that adds a height or a time of its own to each place never moves the calendar with it", () => {
  for (const own of [{ hourHeight: 70 }, { minute: 300 }, { hourHeight: 70, minute: 300 }]) {
    const page = calendarAt(
      { step: "week", date: "2027-03-17" },
      { onPlaceChange: (place) => page.clock.after(400, () => page.setPlace({ ...place, ...own })) },
    );
    page.scroll(480);
    for (let click = 0; click < 3; click++) {
      page.calendar.turn(1);
      page.clock.run(250);
    }
    page.clock.run(2000);
    expect({ own, from: page.picture().from, jumps: page.jumps() }).toEqual({ own, from: "2027-04-05", jumps: 0 });
    dispose();
  }
});

test("an application that keeps only the days in its address can go back after someone scrolled the hours", () => {
  const page = calendarAt(
    { step: "week", date: "2027-03-17" },
    { onPlaceChange: ({ step, date, from }) => page.setPlace({ step, date, from }) },
  );
  for (const minute of [300, 600, 420]) {
    page.scroll(minute);
    page.clock.run(1000);
  }
  page.calendar.turn(1);
  page.clock.run(1000);
  expect(page.picture().from).toBe("2027-03-22");
  page.setPlace({ step: "week", date: "2027-03-17" });
  expect(page.picture().from).toBe("2027-03-15");
});

test("a new height or time for the days in the picture is a wish, unless someone moved the hours since", () => {
  const page = calendarAt({ step: "week", date: "2027-03-17" }, { onPlaceChange: (place) => page.setPlace({ ...place }) });
  page.scroll(480);
  page.clock.run(1000);
  page.setPlace({ ...page.given(), hourHeight: 70 });
  page.setPlace({ ...page.given(), minute: 300 });
  expect(page.hours()).toEqual({ height: 70, minute: 300 });
  page.clock.run(1000);
  page.scroll(600);
  page.setPlace({ ...page.given(), minute: 200 });
  expect(page.hours()).toEqual({ height: 70, minute: 600 });
});

test("a place that the application chooses itself moves the calendar, and the very same one again with a new `go`", () => {
  const { calendar, clock, setPlace, picture } = calendarAt({ step: "week", date: "2027-03-10" }, { onPlaceChange: () => {} });
  calendar.open("month");
  clock.run(1000);
  setPlace({ step: "week", date: "2027-03-10" });
  expect(picture().step).toBe("month");
  setPlace({ step: "week", date: "2027-03-10", go: 1 });
  expect(picture()).toEqual({ view: "hours", step: "week", from: "2027-03-08", day: "2027-03-10" });
  dispose();

  const rolled = calendarAt({ step: "year", date: "2027-03-10" }, { onPlaceChange: () => {} });
  rolled.calendar.open("month");
  rolled.calendar.roll(30);
  rolled.clock.run(1000);
  expect(rolled.picture().from).toBe("2027-09-27");
  rolled.setPlace({ step: "month", date: "2027-03-10" });
  expect(rolled.picture().from).toBe("2027-03-01");
});

test("a told place that never came back is taken for one that is late, and a new `go` moves without doubt", () => {
  const { calendar, clock, setPlace, picture } = calendarAt({ step: "year", date: "2027-03-10" }, { onPlaceChange: () => {} });
  calendar.open("month");
  // The month was told, and so was the place after rolling. The application gave neither back.
  clock.run(1000);
  calendar.roll(30);
  clock.run(1000);
  setPlace({ step: "month", date: "2027-03-10" });
  expect(picture().from).toBe("2027-09-27");
  setPlace({ step: "month", date: "2027-03-10", go: 1 });
  expect(picture().from).toBe("2027-03-01");
  calendar.roll(30);
  clock.run(1000);
  // The same number is no new wish: an application can keep it in its place.
  setPlace({ step: "month", date: "2027-03-10", from: "2027-09-27", go: 1 });
  expect(picture().from).toBe("2027-09-27");
  setPlace({ step: "month", date: "2027-03-10", go: 2 });
  expect(picture().from).toBe("2027-03-01");
});

test("the same place given again for another reason moves nothing, as long as the application knows of no newer one", () => {
  const page = calendarAt({ step: "week", date: "2027-03-10" }, { onPlaceChange: (place) => page.setPlace({ ...place }) });
  const { calendar, clock, setPlace, picture } = page;
  calendar.turn(1);
  clock.run(1000);
  // Someone pages on and opens an event at once, which changes the address around the place.
  calendar.turn(1);
  setPlace({ step: "week", date: "2027-03-17", hourHeight: 52 });
  expect(picture().from).toBe("2027-03-22");
  clock.run(1000);
  // Back is another place than the last one, so it is a wish, although the calendar told it once.
  setPlace({ step: "week", date: "2027-03-17" });
  expect(picture().from).toBe("2027-03-15");
});

test("late heights and times of an hour change nothing, neither in the hours nor in another step", () => {
  const { calendar, clock, setPlace } = calendarAt({ step: "week", date: "2027-03-10" }, { onPlaceChange: () => {} });
  for (const [height, minute] of [
    [60, 300],
    [80, 400],
  ] as const) {
    calendar.setHourHeight(height);
    calendar.minute = minute;
    clock.run(1000);
  }
  setPlace({ step: "week", date: "2027-03-10", hourHeight: 60, minute: 300 });
  expect([calendar.hourHeight(), calendar.minute]).toEqual([80, 400]);
  calendar.setHourHeight(90);
  clock.run(1000);
  calendar.open("month");
  clock.run(1000);
  setPlace({ step: "week", date: "2027-03-10", hourHeight: 80, minute: 400 });
  expect([calendar.step(), calendar.hourHeight(), calendar.minute]).toEqual(["month", 90, 400]);
});

test("whatever a person does while answers take up to three seconds and overtake each other, only a chosen place moves the calendar", () => {
  const random = randomOf(6956);
  const seen = { late: 0, overtaken: 0, chosen: 0, older: 0, again: 0, hours: 0, own: 0 };
  for (let series = 0; series < 1500; series++) {
    const draws = series % 2 ? onlyWeeks : undefined;
    const answers = (["every", "last", "none"] as const)[series % 3]!;
    // A height or a time that the application adds to each place it gives back.
    const adds = answers === "none" ? undefined : [undefined, undefined, { hourHeight: 70 }, { minute: 300 }][random(4)];
    /** What was told and has not come back, by its days. */
    const open: string[] = [];
    const told: TimeCalendarPlace[] = [];
    let newest = 0;
    let latest = 0;
    const key = ({ step, date, from }: TimeCalendarPlace) => `${step} ${date} ${from ?? ""}`;
    const words = (place: TimeCalendarPlace) => `${key(place)} ${place.hourHeight} ${place.minute}`;
    const start = { step: STEPS[random(STEPS.length)]!, date: keyOfDay(dayOfKey("2027-03-10") + random(60) - 30) };
    const log: string[] = [];
    /** Gives a place that is no wish: nothing that a person sees may move. */
    const still = (place: TimeCalendarPlace, what: string) => {
      const looks = () => ({
        ...page.picture(),
        jumps: page.jumps(),
        // Outside the hours nobody sees them, and there they open with what the application adds.
        ...(page.calendar.view() === "hours" && page.hours()),
      });
      const before = looks();
      page.setPlace(place);
      log.push(`${what} ${words(place)}`);
      expect({ series, log, ...looks() }).toEqual({ series, log, ...before });
    };
    const page = calendarAt(start, {
      draws,
      onPlaceChange: (place) => {
        told.push(place);
        open.push(key(place));
        log.push(`told ${words(place)}`);
        const mine = ++newest;
        if (answers === "none") return;
        page.clock.after(random(3001), () => {
          if (answers === "last" && mine !== newest) return;
          if (key(place) !== key(told.at(-1)!)) seen.late++;
          if (mine < latest) seen.overtaken++;
          if (adds) seen.own++;
          latest = Math.max(latest, mine);
          // An address gives new objects with the same words. One with the words of the last place says nothing new.
          const answer = { ...place, ...adds };
          if (words(answer) !== words(page.given())) open.splice(open.indexOf(key(place)), 1);
          still(answer, "back");
        });
      },
    });
    const { calendar, clock, setPlace, picture } = page;
    for (let deed = 0; deed < 14; deed++) {
      const choice = random(16);
      if (choice < 4) calendar.turn(random(2) ? 1 : -1);
      else if (choice < 6 && WEEKS.includes(calendar.view())) calendar.roll(random(13) - 6);
      else if (choice < 8) calendar.open(STEPS[random(STEPS.length)]!);
      else if (choice === 8) calendar.goToNow();
      else if (choice === 9) calendar.setHourHeight(40 + random(4) * 10);
      else if (choice < 12) {
        page.scroll(random(4) * 200);
        if (calendar.view() === "hours") seen.hours++;
      } else if (choice < 14) {
        still(random(2) ? page.given() : { ...page.given() }, "again");
        seen.again++;
      } else {
        // A place of the application's own: another day, one from before, or one that is sure in any case.
        const older = told[random(Math.max(1, told.length))];
        const sure = random(2) === 0;
        const wish: TimeCalendarPlace = {
          ...(older && random(3) ? older : { step: STEPS[random(STEPS.length)]!, date: keyOfDay(dayOfKey("2027-06-01") + deed) }),
        };
        const known = told.at(-1);
        // What never came back, or is the newest that the application knows or gave, can as well be an answer.
        const unsure = open.includes(key(wish)) || (known && key(known) === key(wish)) || key(page.given()) === key(wish);
        if (!sure && unsure) continue;
        const { height, minute } = page.hours();
        setPlace(sure ? { ...wish, go: series * 100 + deed } : wish);
        log.push(`own ${words(wish)}${sure ? " sure" : ""}`);
        seen.chosen++;
        if (older && key(older) === key(wish)) seen.older++;
        const now = { ...picture(), ...page.hours() };
        const hours = { height: wish.hourHeight ?? height, minute: wish.minute ?? minute };
        expect({ series, log, ...now }).toEqual({ series, log, ...createFresh(wish, { draws }), ...hours });
        told.push(wish);
      }
      log.push(`${choice} ${picture().step} ${picture().from}`);
      clock.run([30, 200, 600, 1500][random(4)]!);
    }
    clock.run(5000);
    dispose();
  }
  for (const count of Object.values(seen)) expect(count).toBeGreaterThan(100);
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
