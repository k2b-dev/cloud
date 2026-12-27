import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { createDomTestHarness, type DomTestHarness } from "../../../test/dom";
import { manualClock } from "../../../test/manual-clock";
import type { Calendar } from "./calendar";
import { keyOfDay } from "./days";

// It reaches a Solid module, which only the preload of the behavior tests can compile.
const { createCalendar } = await import("./calendar");

let dom: DomTestHarness;
let dispose = () => {};
beforeEach(() => {
  dom = createDomTestHarness();
});
afterEach(async () => {
  dispose();
  await dom.cleanup();
});

const HOUR = 3_600_000;
/** A calendar that got `now` from the server, on a device whose clock the test sets. */
const calendarAt = (now: string, options?: Parameters<typeof manualClock>[0]) => {
  const clock = manualClock(options);
  let calendar!: Calendar;
  createRoot((end) => {
    dispose = end;
    calendar = createCalendar({ events: [], timeZone: "Europe/Berlin", now, place: { step: "week", date: "2027-03-10" } }, clock);
  });
  const time = () => {
    const minute = Math.floor(calendar.now() % 1440);
    return `${keyOfDay(calendar.today())} ${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;
  };
  return { clock, time, show: () => document.dispatchEvent(new Event("visibilitychange")) };
};

test("a clock of the device that is set back does not hold up the time", () => {
  for (const back of [1, 60, 24 * 60, 365 * 24 * 60]) {
    const { clock, time } = calendarAt("2027-03-10T09:24:00Z");
    clock.set(-back * 60_000);
    clock.run(HOUR / 2);
    expect({ back, time: time() }).toEqual({ back, time: "2027-03-10 10:54" });
    // Again in the middle of the day, and after sleep.
    clock.set(-back * 60_000);
    clock.run(HOUR);
    expect({ back, time: time() }).toEqual({ back, time: "2027-03-10 11:54" });
    // A clock that was set back hides as much sleep, so the calendar is late until it is right again.
    clock.sleep(8 * HOUR);
    clock.run(20_000);
    const late = { 1: "2027-03-10 19:52", 60: "2027-03-10 17:54" }[back] ?? "2027-03-10 11:54";
    expect({ back, time: time() }).toEqual({ back, time: late });
    clock.set(2 * back * 60_000);
    clock.run(HOUR);
    expect({ back, time: time() }).toEqual({ back, time: "2027-03-10 20:54" });
    dispose();
  }
});

test("a clock that is set forward changes nothing where the browser counts sleep itself, and elsewhere until it is right again", () => {
  const sure = calendarAt("2027-03-10T09:24:00Z", { countsSleep: true });
  sure.clock.set(HOUR);
  sure.clock.run(HOUR / 2);
  expect(sure.time()).toBe("2027-03-10 10:54");
  sure.clock.sleep(8 * HOUR);
  sure.clock.run(20_000);
  expect(sure.time()).toBe("2027-03-10 18:54");
  dispose();
  // This browser sees the same as after an hour of sleep. Once the clock is right again, so is the calendar.
  const unsure = calendarAt("2027-03-10T09:24:00Z");
  unsure.clock.set(HOUR);
  unsure.clock.run(HOUR / 2);
  unsure.clock.set(-HOUR);
  unsure.clock.run(HOUR / 2);
  expect(unsure.time()).toBe("2027-03-10 11:24");
});

test("once the clock of the device is right again, so is the calendar, also after sleep", () => {
  const back = calendarAt("2027-03-10T09:24:00Z");
  for (const [set, run, time] of [
    [-HOUR, HOUR / 2, "2027-03-10 10:54"],
    [HOUR, HOUR / 2, "2027-03-10 11:24"],
    [0, 5 * HOUR, "2027-03-10 16:24"],
  ] as const) {
    back.clock.set(set);
    back.clock.run(run);
    expect(back.time()).toBe(time);
  }
  dispose();

  const forward = calendarAt("2027-03-10T09:24:00Z");
  forward.clock.set(HOUR);
  forward.clock.run(HOUR / 2);
  forward.clock.sleep(2 * HOUR);
  forward.clock.run(HOUR / 2);
  forward.clock.set(-HOUR);
  forward.clock.run(HOUR);
  expect(forward.time()).toBe("2027-03-10 14:24");
});

test("a clock that someone sets a few times between sleep never leaves the calendar wrong once it is right again", () => {
  let state = 6937;
  const random = (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
  for (let series = 0; series < 300; series++) {
    const { clock, time } = calendarAt("2027-03-10T09:24:00Z");
    const log: string[] = [];
    let [passed, wrong] = [0, 0];
    const run = (ms: number) => {
      clock.run(ms);
      passed += ms;
    };
    for (let deed = 1 + random(4); deed > 0; deed--) {
      if (random(2)) {
        const by = (random(2) ? 1 : -1) * (1 + random(180)) * 60_000;
        clock.set(by);
        wrong += by;
        log.push(`set ${by}`);
      } else {
        const ms = (1 + random(300)) * 60_000;
        clock.sleep(ms);
        passed += ms;
        log.push(`sleep ${ms}`);
      }
      // Now and then the clock is set while the computer sleeps, and the page sees both at once.
      if (random(4)) run(20_000 * (1 + random(90)));
    }
    if (wrong !== 0) clock.set(-wrong);
    run(60_000);
    const right = Math.floor(9 * 60 + 24 + 60 + passed / 60_000);
    const day = `2027-03-${10 + Math.floor(right / 1440)}`;
    const expected = `${day} ${Math.floor((right % 1440) / 60)}:${String(right % 60).padStart(2, "0")}`;
    expect({ series, log, time: time() }).toEqual({ series, log, time: expected });
    dispose();
  }
});

test("after sleep the time and the day are right as soon as the page shows, also over midnight and both changes of the clocks", () => {
  for (const countsSleep of [false, true]) {
    for (const [now, slept, after] of [
      ["2027-03-10T21:30:30Z", 9, "2027-03-11 7:30"],
      // The night in which 2:00 becomes 3:00, and the one in which 3:00 becomes 2:00.
      ["2027-03-27T21:30:30Z", 9, "2027-03-28 8:30"],
      ["2027-10-30T20:30:30Z", 9, "2027-10-31 6:30"],
    ] as const) {
      const { clock, time, show } = calendarAt(now, { countsSleep });
      clock.run(25_000);
      clock.sleep(slept * HOUR);
      show();
      expect({ countsSleep, now, time: time() }).toEqual({ countsSleep, now, time: after });
      dispose();
    }
  }
});
