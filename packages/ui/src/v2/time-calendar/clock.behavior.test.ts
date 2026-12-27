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
    clock.sleep(8 * HOUR);
    clock.run(20_000);
    expect({ back, time: time() }).toEqual({ back, time: "2027-03-10 19:54" });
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
