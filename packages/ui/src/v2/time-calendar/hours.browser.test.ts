import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs, pressAcrossRebuild, settled } from "../../../test/browser";
import { manyEvents, shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages, swing, swingUnevenly, swingWithHangs } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarPlace } from "./types";

/** Day and week with their hours: how they swipe, roll and stretch. What they show is in `hours-picture`. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const SCROLLER = ".k2-tcal-hours-scroll";
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "week",
  date: "2027-03-10",
  events: shopEvents(),
  ...rest,
});
const title = (page: Page) => page.locator(".k2-tcal-heading h2").innerText();
const front = (page: Page, rest: string) => page.locator(`[data-front] ${rest}`);
const arrow = (page: Page, way: "back" | "on") => page.locator(".k2-tcal-arrow")[way === "on" ? "last" : "first"]();

/** Where the picture stands: the first day in front, px beside its place, the height of an hour and the minute above. */
const stand = (page: Page) =>
  page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".k2-tcal-hours-scroll")!;
    const net = document.querySelector<HTMLElement>(".k2-tcal-net")!;
    const shown = document.querySelector<HTMLElement>(".k2-tcal-hour-page[data-front]")!;
    const head = document.querySelector<HTMLElement>(".k2-tcal-hours-head")!;
    const left = document.querySelector<HTMLElement>(".k2-tcal-times")!.getBoundingClientRect().right;
    const hour = net.getBoundingClientRect().height / 24;
    return {
      day: shown.querySelector<HTMLElement>("[data-day]")!.dataset.day!,
      // `+ 0`: a hair to the left of its place rounds to -0, which is not equal to 0.
      off: Math.round((shown.getBoundingClientRect().left - left) * 10) / 10 + 0,
      hour,
      minute: Math.round((scroller.scrollTop / hour) * 60),
      head: head.getBoundingClientRect().height,
    };
  });
/** Waits until nothing moves and the calendar has heard of it. */
const rested = async (page: Page) => {
  await page.evaluate(async () => {
    const scroller = document.querySelector<HTMLElement>(".k2-tcal-hours-scroll")!;
    const at = () => `${scroller.scrollLeft} ${scroller.scrollTop} ${scroller.scrollHeight} ${scroller.dataset.free}`;
    let [last, since] = [at(), performance.now()];
    const begin = since;
    while (performance.now() - since < 260 || scroller.dataset.free !== undefined) {
      if (performance.now() - begin > 6000) throw new Error(`the hours never rested: ${at()}`);
      await new Promise((done) => setTimeout(done, 20));
      if (at() !== last) [last, since] = [at(), performance.now()];
    }
  });
  await settled(page);
};

const week = (count: number) => keyOfDay(dayOfKey("2027-03-08") + 7 * count);
/** The px in the window of a time of the day. */
const yOf = (page: Page, hour: number) =>
  page.evaluate((at) => {
    const { top, height } = document.querySelector(".k2-tcal-net")!.getBoundingClientRect();
    return top + (at * height) / 24;
  }, hour);

test("one swipe is one week, thirty times on and thirty times back, and the time above stays", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await page.mouse.move(600, 500);
    await settled(page);
    const { minute, head } = await stand(page);
    let at = 0;
    for (const way of [1, -1]) {
      for (let count = 1; count <= 30; count++) {
        at += await swing(page, way * 340, way * 20, 10);
        await rested(page);
        const now = await stand(page);
        // the hours keep their place on the screen while the heads above them grow
        const kept = Math.abs(now.minute - ((now.head - head) / now.hour) * 60 - minute) <= 1;
        expect({ way, count, day: now.day, off: now.off, kept }).toEqual({ way, count, day: week(at), off: 0, kept: true });
      }
      if (way === 1) expect(at).toBeGreaterThanOrEqual(30);
    }
  });
}, 120_000);

test("a swipe that rolls out while the browser hangs is still one week", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const hangs = [[], [12, 24, 40], [9, 20, 33, 48], [16, 17, 30]];
    let at = 0;
    for (const now of hangs) {
      at += await swingWithHangs(page, SCROLLER, 60, now);
      await rested(page);
      expect({ now, ...(await stand(page)) }).toMatchObject({ now, day: week(at), off: 0 });
    }
    // steps of one size at uneven times are no second swipe either
    at += await swingUnevenly(page, SCROLLER, new Array(30).fill(22), [2, 14, 6, 21, 3]);
    await rested(page);
    expect(await stand(page)).toMatchObject({ day: week(at), off: 0 });
    expect(at).toBeGreaterThanOrEqual(hangs.length + 1);
  });
}, 40_000);

test("a swipe that hesitates for a moment at its start is one week, and not none", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    let at = 0;
    for (const pause of [100, 110, 120, 130]) {
      const ways = [6, 9, 12, ...new Array(24).fill(22)];
      at += await swingUnevenly(page, SCROLLER, ways, [8, 8, pause, ...new Array(24).fill(8)]);
      await rested(page);
      expect({ pause, ...(await stand(page)) }).toMatchObject({ pause, day: week(at), off: 0 });
    }
    expect(at).toBe(4);
  });
}, 30_000);

test("quick swipes and quick clicks all count, and a short or slanted way changes nothing", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await page.mouse.move(600, 500);
    await swing(page, 40, 0, 6);
    await rested(page);
    expect(await stand(page)).toMatchObject({ day: week(0), off: 0 });
    const before = (await stand(page)).minute;
    // mostly down: it rolls, and the page does not shake
    const offs = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>(".k2-tcal-hours-scroll")!;
      const seen = new Set([scroller.scrollLeft]);
      scroller.addEventListener("scroll", () => seen.add(scroller.scrollLeft));
      Object.assign(window, { seen });
      return seen.size;
    });
    expect(offs).toBe(1);
    await swing(page, 40, 160, 12);
    await rested(page);
    expect(await page.evaluate(() => (window as unknown as { seen: Set<number> }).seen.size)).toBe(1);
    expect((await stand(page)).minute).toBeGreaterThan(before + 100);
    let at = 0;
    for (let count = 0; count < 5; count++) {
      at += await swing(page, 300, 0, 6);
      await page.waitForTimeout(150);
    }
    await rested(page);
    expect(await stand(page)).toMatchObject({ day: week(at), off: 0 });
    expect(at).toBeGreaterThanOrEqual(5);
    // every click counts from where the last one leads, also far beyond the pages there are
    await arrow(page, "back").evaluate((button: HTMLElement) => {
      for (let at = 0; at < 90; at++) button.click();
    });
    if (at === 5) expect(await title(page)).toBe("21.–27. Juli 2025");
    await rested(page);
    expect(await stand(page)).toMatchObject({ day: week(at - 90), off: 0 });
    // Today comes back with the time at which the hours open
    await page.locator(".k2-tcal-today").click();
    await rested(page);
    const { minute, ...back } = await stand(page);
    expect(back).toMatchObject({ day: week(0), off: 0 });
    expect(Math.abs(minute - 406)).toBeLessThanOrEqual(1);
  });
}, 40_000);

test("Shift and a wheel with notches turn one page a notch, in the week and on a day", async () => {
  for (const [step, days, first] of [
    ["week", 7, "2027-03-08"],
    ["day", 1, "2027-03-10"],
  ] as const) {
    await pages.open(scene({ step }), WIDE, async (page) => {
      await page.mouse.move(600, 500);
      await page.keyboard.down("Shift");
      for (let at = 1; at <= 3; at++) {
        await page.mouse.wheel(0, 120);
        await rested(page);
        expect(await stand(page)).toMatchObject({ day: keyOfDay(dayOfKey(first) + at * days), off: 0 });
      }
      await page.mouse.wheel(0, -120);
      await page.keyboard.up("Shift");
      await rested(page);
      expect(await stand(page)).toMatchObject({ day: keyOfDay(dayOfKey(first) + 2 * days), off: 0 });
    });
  }
}, 30_000);

test("the application hears once that the picture rests, and an address moves it without an answer", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await page.waitForTimeout(400);
    // where it opens is no change
    expect(await page.evaluate(() => window.calendarPage.places)).toEqual([]);
    // three pages in a row are one change
    await arrow(page, "on").evaluate((button: HTMLElement) => {
      for (let at = 0; at < 3; at++) button.click();
    });
    await rested(page);
    await page.waitForTimeout(250);
    const places = await page.evaluate(() => window.calendarPage.places);
    expect(places.map(([{ step, date, hourHeight }, history]) => ({ step, date, hourHeight, history }))).toEqual([
      { step: "week", date: keyOfDay(dayOfKey("2027-03-10") + 21), hourHeight: 52, history: "replace" },
    ]);
    await page.evaluate(() => window.calendarPage.setPlace({ step: "week", date: "2027-06-02", hourHeight: 80, minute: 600 }));
    expect(await stand(page)).toMatchObject({ day: "2027-05-31", off: 0, hour: 80, minute: 600 });
    await page.waitForTimeout(250);
    expect(await page.evaluate(() => window.calendarPage.places.length)).toBe(1);
  });
}, 20_000);

test("a place that the application goes to in the middle of a movement stands as it was asked for, and one that only comes back moves nothing", async () => {
  const at = { x: 620, y: 500 };
  const wheel = (page: Page, ...steps: { deltaX?: number; deltaY?: number; ctrlKey?: boolean }[]) =>
    page.evaluate(
      ({ at, steps }) => {
        for (const [index, step] of steps.entries()) {
          if (index) window.calendarPage.clock!.run(16);
          const event = new WheelEvent("wheel", { ...step, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true });
          document.elementFromPoint(at.x, at.y)!.dispatchEvent(event);
        }
      },
      { at, steps },
    );
  const pullTo = async (page: Page, frame: boolean) => {
    await page.mouse.move(30, 400);
    await page.mouse.down();
    await page.mouse.move(30, 440);
    if (frame) await page.evaluate(() => window.calendarPage.clock!.run(16));
    await page.mouse.move(30, 460);
  };
  const MOVEMENTS: Record<string, (page: Page) => Promise<unknown>> = {
    "a pull at the times": (page) => pullTo(page, true),
    "a pull at the times that nobody has seen yet": (page) => pullTo(page, false),
    "a double click on the times": (page) => page.mouse.dblclick(30, 460),
    "a pinch": (page) => wheel(page, ...Array.from({ length: 5 }, () => ({ deltaY: -4, ctrlKey: true }))),
    "a swipe": (page) => wheel(page, ...Array.from({ length: 5 }, () => ({ deltaX: 40 }))),
    "the arrow": (page) => arrow(page, "on").click(),
    Today: (page) => page.locator(".k2-tcal-today").click(),
    "the pulled slider": async (page) => {
      await page.locator('.k2-tcal-step[aria-checked="true"]').hover();
      await page.mouse.down();
      await page.locator('.k2-tcal-step[data-step="day"]').hover({ force: true });
    },
  };
  const start: TimeCalendarPlace = { step: "week", date: "2027-03-10", hourHeight: 60, minute: 480 };
  const wishes: TimeCalendarPlace[] = [
    start,
    { step: "week", date: "2027-06-02", hourHeight: 80, minute: 600 },
    { step: "day", date: "2027-06-02", hourHeight: 90, minute: 300 },
  ];
  const wrong: string[] = [];
  const work = (wish: TimeCalendarPlace) =>
    pages.open(scene({ manual: true, remembers: { hourHeight: 60, minute: 480 } }), WIDE, async (page) => {
      const looks = async () => {
        await page.evaluate(async () => {
          for (let frames = 0; frames < 8; frames++) {
            window.calendarPage.clock!.run(250);
            await new Promise(requestAnimationFrame);
          }
        });
        await settled(page);
        return { ...(await stand(page)), step: await page.locator(".k2-tcal").getAttribute("data-step") };
      };
      const go = (place: TimeCalendarPlace) => page.evaluate((place) => window.calendarPage.setPlace(place), place);
      const asked = {
        day: wish.step === "day" ? wish.date : keyOfDay(dayOfKey(wish.date) - 2),
        off: 0,
        hour: wish.hourHeight,
        minute: wish.minute,
        step: wish.step,
      };
      for (const [name, move] of Object.entries(MOVEMENTS)) {
        await go(start);
        await looks();
        await move(page);
        await go(wish);
        const compare = async (when: string) => {
          const { head: _, ...now } = await looks();
          if (!Bun.deepEquals(now, asked)) wrong.push(`${name}${when}: ${JSON.stringify(now)} instead of ${JSON.stringify(asked)}`);
        };
        await compare("");
        // What the pointer still does counts for nothing.
        await page.mouse.move(34, 520);
        await compare(", moved on");
        await page.mouse.up();
        await compare(", let go");
        await page.evaluate(() => window.calendarPage.giveBack({ step: "week", date: "2027-01-13", hourHeight: 44, minute: 60 }));
        await compare(", and another place came back");
      }
    });
  await Promise.all(wishes.map(work));
  expect(wrong).toEqual([]);
}, 60_000);

test("dragging the times stretches the hours, the time under the pointer goes along, and a double click resets", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const x = 30;
    const start = await yOf(page, 12);
    await page.mouse.move(x, start);
    await page.mouse.down();
    const away: number[] = [];
    for (let at = 1; at <= 20; at++) {
      await page.mouse.move(x, start + at * 7);
      await page.evaluate(() => new Promise(requestAnimationFrame));
      await page.evaluate(() => new Promise(requestAnimationFrame));
      // settled: the time has to stay under the pointer while the hours still stretch
      away.push(Math.abs((await yOf(page, 12)) - start - at * 7));
    }
    expect(Math.max(...away)).toBeLessThanOrEqual(1.6);
    await page.mouse.up();
    await rested(page);
    const tall = await stand(page);
    expect(tall.hour).toBe(118);
    const labels = () =>
      page
        .locator(".k2-tcal-times > span:not([data-yields])")
        .evaluateAll((all) => all.filter((one) => getComputedStyle(one).display !== "none").map((one) => one.textContent));
    expect(await labels()).toContain("11:30");
    // as flat as it gets: the whole day fits exactly
    await page.mouse.move(x, 500);
    await page.mouse.down();
    await page.mouse.move(x, 440, { steps: 4 });
    await page.mouse.move(x, -260, { steps: 12 });
    await page.mouse.up();
    await rested(page);
    const room = await page.locator(SCROLLER).evaluate((element) => [element.scrollHeight - element.clientHeight, element.clientHeight]);
    expect(room[0]).toBe(0);
    const flat = await stand(page);
    expect(flat.hour).toBe(Math.floor((room[1]! - flat.head) / 24));
    expect(flat.minute).toBe(0);
    await page.mouse.dblclick(x, await yOf(page, 12));
    await page.waitForFunction(() => document.querySelector(".k2-tcal-net")!.getBoundingClientRect().height === 52 * 24);
    await rested(page);
    await page.waitForTimeout(250);
    // the application can remember the height
    const heights = await page.evaluate(() => window.calendarPage.places.map(([place]) => place.hourHeight));
    expect(heights.at(-1)).toBe(52);
    expect(heights).toContain(118);
  });
}, 30_000);

/** Waits until zooming, turning and stretching that go on are over. A gesture ends with the first frame after its timer. */
const gestureOver = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((done) => setTimeout(done, 340));
    await new Promise(requestAnimationFrame);
  });
/** Two fingers on a trackpad that go apart or together, in steps of one frame; the px that the held hour is away. */
const pinch = async (page: Page, at: { x: number; y: number }, factor: number, steps = 12) => {
  await gestureOver(page);
  return page.evaluate(
    async ({ at, factor, steps }) => {
      const net = document.querySelector(".k2-tcal-net");
      const shareAt = () => {
        if (!net) return 0;
        const { top, height } = net.getBoundingClientRect();
        return (at.y - top) / height;
      };
      const held = shareAt();
      let away = 0;
      for (let step = 0; step < steps; step++) {
        document.elementFromPoint(at.x, at.y)!.dispatchEvent(
          new WheelEvent("wheel", {
            ctrlKey: true,
            deltaY: (-75 * Math.log(factor)) / steps,
            clientX: at.x,
            clientY: at.y,
            bubbles: true,
            cancelable: true,
          }),
        );
        // One frame and no more: the next step then comes before the calendar can take a page that hangs for fingers that
        // let go. With two frames a slow machine made two gestures of one.
        await new Promise(requestAnimationFrame);
        if (net?.isConnected) away = Math.max(away, Math.abs(shareAt() - held) * net.getBoundingClientRect().height);
      }
      return away;
    },
    { at, factor, steps },
  );
};

test("dragging from the times, a free hour or the row for whole days never rolls the week away, and a press sets the focus", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const now = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.hour ?? document.activeElement!.tagName);
    const right = WIDE.width - 2;
    for (const { name, from, to } of [
      { name: "the times", from: { x: 30, y: 500 }, to: { x: 2, y: 560 } },
      { name: "a free hour, over the times", from: { x: 200, y: 700 }, to: { x: 2, y: 640 } },
      { name: "a free hour, over the edge", from: { x: 1000, y: 700 }, to: { x: right, y: 640 } },
      { name: "whole days, over the edge", from: { x: 1000, y: 0 }, to: { x: right, y: 0 } },
    ]) {
      const lane = (await front(page, '.k2-tcal-whole-day[data-day="2027-03-14"]').boundingBox())!;
      const y = (at: number) => at || lane.y + lane.height - 3;
      await front(page, '[data-entry="stand"]').focus();
      await page.mouse.move(from.x, y(from.y));
      await page.mouse.down();
      // not an entry, whose own drag is the browser's until it can be moved
      expect({ name, focus: await now() }).toEqual({ name, focus: "BODY" });
      for (let step = 1; step <= 12; step++) {
        await page.mouse.move(from.x + ((to.x - from.x) * step) / 12, y(from.y) + ((y(to.y) - y(from.y)) * step) / 12);
        await page.waitForTimeout(16);
      }
      // the browser would go on rolling for as long as the pointer waits at the edge
      await page.waitForTimeout(500);
      // settled: nothing may roll while the pointer is still held
      expect({ name, ...(await stand(page)) }).toMatchObject({ name, day: "2027-03-08", off: 0 });
      await page.mouse.up();
      await rested(page);
      expect({ name, ...(await stand(page)) }).toMatchObject({ name, day: "2027-03-08", off: 0 });
    }
    await page.mouse.click(200, 700);
    expect(await now()).toMatch(/^\d+$/);
  });
}, 40_000);

test("a new pull at the times that begins before the last one was drawn keeps the height of an hour", async () => {
  await pages.open(scene({ manual: true }), WIDE, async (page) => {
    const run = (ms: number) => page.evaluate((ms) => window.calendarPage.clock!.run(ms), ms);
    await run(1000);
    await page.mouse.move(30, 400);
    await page.mouse.down();
    await page.mouse.move(30, 440);
    // let go and pressed again, and no frame came in between
    await page.mouse.up();
    await page.mouse.down();
    await run(16);
    // settled: the frame of the first pull must not reach the second one
    expect((await stand(page)).hour).toBe(66);
    await page.mouse.move(30, 460);
    await run(16);
    await page.mouse.up();
    await run(1000);
    // settled: the time of the calendar only runs when the test says so
    expect((await stand(page)).hour).toBe(74);
    await page.mouse.dblclick(30, 460);
    await run(1000);
    // settled: as above
    expect((await stand(page)).hour).toBe(52);
  });
}, 20_000);

test("pinching and Ctrl with the wheel keep the time under the pointer and rest on whole px", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const at = { x: 620, y: await yOf(page, 13) };
    await page.mouse.move(at.x, at.y);
    await settled(page);
    expect(await pinch(page, at, 1.6)).toBeLessThanOrEqual(1.6);
    await rested(page);
    expect((await stand(page)).hour).toBe(84);
    expect(Math.abs((await yOf(page, 13)) - at.y)).toBeLessThanOrEqual(1.6);
    expect(await pinch(page, at, 0.55)).toBeLessThanOrEqual(1.6);
    await rested(page);
    expect((await stand(page)).hour).toBe(46);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
    await page.waitForTimeout(400);
    await rested(page);
    expect((await stand(page)).hour).toBe(55);
    expect(Math.abs((await yOf(page, 13)) - at.y)).toBeLessThanOrEqual(2.6);
  });
}, 20_000);

test("zooming leads from the weeks into the week and the day under the pointer, and out again", async () => {
  const step = (page: Page) => page.locator(".k2-tcal").getAttribute("data-step");
  await pages.open(scene({ step: "2weeks" }), WIDE, async (page) => {
    const box = (await page.locator('.k2-tcal-week [data-day="2027-03-18"]').boundingBox())!;
    const at = { x: box.x + 90, y: box.y + box.height / 2 };
    await page.mouse.move(at.x, at.y);
    await settled(page);
    await pinch(page, at, 1.8);
    await gestureOver(page);
    await settled(page);
    expect([await step(page), (await stand(page)).day]).toEqual(["week", "2027-03-15"]);
    // further in: first to the tallest hours, then into the day
    await pinch(page, at, 4);
    await rested(page);
    expect((await stand(page)).hour).toBe(168);
    await pinch(page, at, 1.3);
    await gestureOver(page);
    expect([await step(page), (await stand(page)).day]).toEqual(["day", "2027-03-18"]);
    await page.locator(".k2-tcal-cursor").focus();
    await page.keyboard.press("2");
    await rested(page);
    expect([await step(page), (await stand(page)).day]).toEqual(["week", "2027-03-15"]);
    await pinch(page, at, 0.16);
    await rested(page);
    await pinch(page, at, 0.8);
    await gestureOver(page);
    expect(await step(page)).toBe("2weeks");
    expect(await page.locator('.k2-tcal-week [data-day="2027-03-18"]').count()).toBe(1);
  });
}, 30_000);

test("a pinch that leaves the hours keeps neither its height nor its time, so they open again where they stood", async () => {
  const shows = async (page: Page) => {
    await gestureOver(page);
    await settled(page);
    return page.locator(".k2-tcal").getAttribute("data-step");
  };
  for (const minute of [undefined, 615]) {
    await pages.open(scene(), WIDE, async (page) => {
      if (minute) await page.evaluate((minute) => window.calendarPage.setPlace({ step: "week", date: "2027-03-10", minute }), minute);
      await rested(page);
      const before = await stand(page);
      expect(before.minute).toBeGreaterThanOrEqual(400);
      const same = async () => {
        await rested(page);
        const { hour, minute } = await stand(page);
        expect(hour).toBe(before.hour);
        expect(Math.abs(minute - before.minute)).toBeLessThanOrEqual(1);
      };
      const at = { x: 620, y: 500 };
      await page.mouse.move(at.x, at.y);
      await settled(page);
      // out into the weeks, and back with the slider
      await pinch(page, at, 0.4);
      expect(["week", "day"]).not.toContain(await shows(page));
      await page.locator('.k2-tcal-step[data-step="week"]').click();
      await same();
      const told = await page.evaluate(() => window.calendarPage.known);
      expect(Math.abs(told.minute! - before.minute)).toBeLessThanOrEqual(1);
      // from a day straight into the week
      await page.locator('.k2-tcal-step[data-step="day"]').click();
      await same();
      await pinch(page, at, 0.4);
      expect(await shows(page)).toBe("week");
      await same();
      // and with a gesture that gets the hours to their tallest first, from the week into the day
      await pinch(page, at, 6);
      expect(await shows(page)).toBe("day");
      await same();
    });
  }
}, 40_000);

test("the heads grow once the week rests, and the hours stay where they are, also when entries arrive", async () => {
  const whole = (count: number) =>
    Array.from({ length: count }, (_, at) => ({ id: `w${at}`, title: `Ganzer Tag ${at}`, start: "2027-03-17", end: "2027-03-19" }));
  await pages.open(scene({ events: [...shopEvents(), ...whole(3)] }), WIDE, async (page) => {
    await rested(page);
    const [before, line] = [await stand(page), await yOf(page, 12)];
    // a week with other heads is no reason to stay at the one that rests
    await arrow(page, "on").click();
    expect(await title(page)).toBe("15.–21. März 2027");
    await rested(page);
    const after = await stand(page);
    expect(after.head).toBeGreaterThan(before.head);
    expect(await yOf(page, 12)).toBe(line);
    await page.evaluate((events) => window.calendarPage.setEvents(events), [...shopEvents(), ...whole(1)]);
    await rested(page);
    expect((await stand(page)).head).toBeLessThan(after.head);
    expect(await yOf(page, 12)).toBe(line);
  });
}, 20_000);

test("swiping over the small card turns the page below it", async () => {
  await pages.open(scene({ opens: true }), WIDE, async (page) => {
    await front(page, '[data-entry="costs"]').click();
    const card = page.locator(".k2-tcal-window");
    expect(await card.locator("h4").innerText()).toBe("Kalkulation für den Herbst");
    // it stands beside its block
    await settled(page);
    const [box, block] = [(await card.boundingBox())!, (await front(page, '[data-entry="costs"]').boundingBox())!];
    expect(box.x >= block.x + block.width || box.x + box.width <= block.x).toBe(true);
    await page.mouse.move(box.x + 40, box.y + 20);
    // a movement that begins right after a click takes the card along
    await page.waitForTimeout(300);
    const at = await swing(page, 340, 0, 10);
    await rested(page);
    expect(await stand(page)).toMatchObject({ day: week(at), off: 0 });
    expect(await card.count()).toBe(0);
    // the event that had it lies in the week before now, and no key opens it from there
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await card.count()).toBe(0);
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.day)).toBe(keyOfDay(dayOfKey("2027-03-10") + 7 * at));
  });
}, 20_000);

test("a click counts when new data arrives between pressing and letting go, and in the middle of a glide", async () => {
  const later = shopEvents().map((event) => (event.id === "costs" ? { ...event, title: "Kalkulation neu" } : event));
  const longer = later.map((event) => (event.id === "costs" ? { ...event, end: "2027-03-10T12:00" } : event));
  const elsewhere = later.map((event) => (event.id === "costs" ? { ...event, start: "2027-03-11T09:30", end: "2027-03-11T11:00" } : event));
  await pages.open(scene({ opens: true }), WIDE, async (page) => {
    const card = page.locator(".k2-tcal-window");
    for (const events of [later, longer, elsewhere]) {
      await pressAcrossRebuild(page, front(page, '[data-entry="costs"]'), () =>
        page.evaluate((next) => window.calendarPage.setEvents(next), events),
      );
      expect(await card.locator("h4").innerText()).toBe("Kalkulation neu");
      await page.keyboard.press("Escape");
    }
    // the same entry keeps its element and the focus
    await front(page, '[data-entry="stand"]').focus();
    await page.evaluate((next) => window.calendarPage.setEvents(next), longer);
    expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.entry)).toBe("stand");
    // the week it leads to is in front at once
    await arrow(page, "on").click();
    await page.waitForFunction(() => {
      const entry = document.querySelector<HTMLElement>('.k2-tcal-hour-page[data-front] [data-entry="start-6"]');
      entry?.click();
      return !!entry;
    });
    expect(await card.locator("h4").innerText()).toBe("Wochenstart");
  });
}, 20_000);

test("a click right after a page turned or while the hours roll opens the card of what lay there, until the next roll", async () => {
  // nearly everything is an entry, so that there is one below the pointer at any moment
  const events = Array.from({ length: 200 }, (_, at) => {
    const day = keyOfDay(dayOfKey("2026-12-01") + at);
    return { id: day, title: `Tag ${day}`, start: `${day}T01:00`, end: `${day}T23:00` };
  });
  for (const step of ["week", "day"] as const) {
    await pages.open(scene({ step, events, opens: true }), WIDE, async (page) => {
      const card = page.locator(".k2-tcal-window");
      await page.evaluate(() => {
        const seen = { hit: undefined as string | undefined, pause: 0 };
        Object.assign(window, { seen });
        window.addEventListener(
          "pointerdown",
          (event) => {
            seen.hit = (event.target as Element).closest<HTMLElement>("[data-entry]")?.dataset.entry;
          },
          true,
        );
        let last = performance.now();
        const frame = () => {
          seen.pause = Math.max(seen.pause, performance.now() - last);
          last = performance.now();
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      const seen = () =>
        page.evaluate(() => {
          const { seen } = window as unknown as { seen: { hit?: string; pause: number } };
          const { hit, pause } = seen;
          seen.pause = 0;
          return { hit, pause };
        });
      const deeds = {
        on: () => arrow(page, "on").evaluate((button: HTMLElement) => button.click()),
        back: () => arrow(page, "back").evaluate((button: HTMLElement) => button.click()),
        down: () => page.mouse.wheel(0, 120),
        up: () => page.mouse.wheel(0, -120),
      };
      let opened = 0;
      await page.mouse.move(600, 500);
      for (const [deed, run] of Object.entries(deeds)) {
        const tries = [0, 40, 80, 130, 180, 260].map((wait) => ({ wait, left: 4 }));
        for (const { wait, left } of tries) {
          const again = () => left > 1 && tries.push({ wait, left: left - 1 });
          await seen();
          await run();
          await page.waitForTimeout(wait);
          await page.mouse.down();
          await page.mouse.up();
          await rested(page);
          const { hit, pause } = await seen();
          // the line between two days went by below the pointer
          if (hit === undefined) {
            again();
            continue;
          }
          // nobody can tell a wheel that goes on after a machine stood still for so long from a new movement
          if ((deed === "down" || deed === "up") && pause > 200) {
            await page.keyboard.press("Escape");
            again();
            continue;
          }
          opened++;
          const shown = await card.locator("h4").allInnerTexts();
          expect({ step, deed, wait, shown }).toEqual({ step, deed, wait, shown: [`Tag ${hit}`] });
          await page.keyboard.press("Escape");
        }
      }
      expect(opened).toBeGreaterThanOrEqual(16);
      await page.mouse.down();
      await page.mouse.up();
      expect(await card.count()).toBe(1);
      await page.waitForTimeout(300);
      await page.mouse.wheel(0, 60);
      await rested(page);
      expect(await card.count()).toBe(0);
    });
  }
}, 60_000);

for (const [what, step, key] of [
  ["open-day", "week", "2027-03-11"],
  ["more", "week", "2027-03-11"],
  ["open-week", "month", "2027-03-08"],
] as const) {
  test(`a press on [data-${what}] counts for the day it began on, although the page moves on before it is let go`, async () => {
    const events = Array.from({ length: 120 * 6 }, (_, at) => {
      const day = keyOfDay(dayOfKey("2027-01-04") + Math.floor(at / 6));
      return { id: `whole-${at}`, title: `Ganzer Tag ${at}`, start: day, end: keyOfDay(dayOfKey(day) + 1) };
    });
    for (const way of ["on", "back"] as const) {
      await pages.open(scene({ step, events }), WIDE, async (page) => {
        const box = (await page.locator(`.k2-tcal-area [data-${what}="${key}"]`).boundingBox())!;
        const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await arrow(page, way).evaluate((button: HTMLElement) => button.click());
        await page.waitForFunction(({ x, y, what, key }) => document.elementFromPoint(x, y)?.closest(`[data-${what}="${key}"]`) === null, {
          ...at,
          what,
          key,
        });
        await page.mouse.up();
        if (what === "more") {
          const name = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
          expect(await page.locator(".k2-tcal-window h4").allInnerTexts()).toEqual([name.format(new Date(key))]);
          return;
        }
        expect(await page.locator(".k2-tcal").getAttribute("data-step")).toBe(what === "open-day" ? "day" : "week");
        await rested(page);
        expect((await stand(page)).day).toBe(key);
      });
    }
  }, 40_000);
}

/** Counts what was drawn or changed below an element while `run` was going on. */
const work = async (page: Page, run: () => Promise<unknown>) => {
  await page.evaluate(() => {
    const seen = { added: 0, changed: 0, atOnce: 0 };
    const watch = new MutationObserver((records) => {
      const before = seen.added;
      for (const { type, target, addedNodes } of records) {
        const inEntry = target instanceof Element && target.closest("[data-entry]");
        if (inEntry) seen.changed++;
        if (type === "childList") for (const node of addedNodes) if (node instanceof HTMLElement && node.dataset.entry) seen.added++;
      }
      seen.atOnce = Math.max(seen.atOnce, seen.added - before);
    });
    watch.observe(document.querySelector(".k2-tcal-hours")!, { subtree: true, childList: true, attributes: true });
    Object.assign(window, { seen, watch });
  });
  await run();
  return page.evaluate(() => (window as unknown as { seen: { added: number; changed: number; atOnce: number } }).seen);
};

test("swiping, stretching and data that arrives again draw nothing that stands already", async () => {
  const events = manyEvents(3000);
  await pages.open(scene({ events }), { width: 1440, height: 900 }, async (page) => {
    await rested(page);
    await page.waitForTimeout(200);
    const perWeek = await front(page, "[data-entry]").count();
    expect(perWeek).toBeGreaterThan(20);
    await page.mouse.move(700, 500);
    // one new week beside the picture is drawn, and nothing in front of it changes
    let turned = 0;
    const swiped = await work(page, async () => {
      turned = await swing(page, 340, 0, 10);
      await rested(page);
      await page.waitForTimeout(100);
    });
    expect(swiped.added).toBeLessThanOrEqual(turned * perWeek);
    expect(swiped.changed).toBeLessThanOrEqual(2 * turned * perWeek);
    // it comes little by little, because a whole week at once holds up the swipe
    expect(swiped.atOnce).toBeLessThanOrEqual(perWeek / 2);
    const again = await work(page, async () => {
      await page.evaluate((next) => window.calendarPage.setEvents(next), manyEvents(3000));
      await page.waitForTimeout(100);
    });
    expect(again).toMatchObject({ added: 0, changed: 0 });
    // a few px of an hour move everything, but no entry is touched as long as the same words fit
    const stretched = await work(page, async () => {
      await page.mouse.move(30, 500);
      await page.mouse.down();
      await page.mouse.move(30, 506, { steps: 6 });
      await page.waitForTimeout(50);
    });
    expect(stretched).toMatchObject({ added: 0, changed: 0 });
    await page.mouse.up();
  });
}, 40_000);

test("a page comes and goes in a place that stays, and the event with the focus stays the same element, also when all places move", async () => {
  // the week in which all places move, long after the last of the many events
  const later = { id: "later", title: "Herbst planen", start: `${week(23)}T10:00`, end: `${week(23)}T11:30` };
  await pages.open(scene({ events: [...manyEvents(300), later] }), WIDE, async (page) => {
    await rested(page);
    await page.evaluate(() => {
      const seen = { moved: 0 };
      const watch = new MutationObserver((records) => {
        for (const { addedNodes, removedNodes } of records) seen.moved += addedNodes.length + removedNodes.length;
      });
      for (const places of document.querySelectorAll(".k2-tcal-page-places")) watch.observe(places, { childList: true });
      Reflect.set(window, "places", { seen, watch });
    });
    const places = () =>
      page.evaluate(() => {
        const { seen, watch }: { seen: { moved: number }; watch: MutationObserver } = Reflect.get(window, "places");
        for (const { addedNodes, removedNodes } of watch.takeRecords()) seen.moved += addedNodes.length + removedNodes.length;
        const pages = [...document.querySelectorAll<HTMLElement>(".k2-tcal-heads")].map(({ dataset }) => dataset.start!);
        const most = Math.max(...[...document.querySelectorAll(".k2-tcal-page-place")].map((place) => place.childElementCount));
        const { moved } = seen;
        seen.moved = 0;
        return {
          moved,
          most,
          inOrder: pages.join() === pages.toSorted().join(),
          focused: document.activeElement?.getAttribute("data-entry"),
        };
      });
    const turn = async (times: number) => {
      for (let count = 0; count < times; count++) {
        await arrow(page, "on").click();
        await rested(page);
      }
    };
    /** Gives the focus to an entry of the week in front. No text of the calendar can be marked, so the focus is what can get lost. */
    const take = () =>
      front(page, "[data-entry]:not([data-look='bar'])")
        .first()
        .evaluate((entry: HTMLElement) => {
          entry.focus({ preventScroll: true });
          Reflect.set(window, "taken", entry);
          return entry.dataset.entry!;
        });
    const isStillThere = () => page.evaluate(() => (Reflect.get(window, "taken") as Element).isConnected);

    await take();
    await turn(2);
    expect(await isStillThere()).toBe(true);
    expect(await places()).toMatchObject({ moved: 0, most: 1, inOrder: true });

    // Close to its end all places move to the middle, and the week in front stays what it is.
    await turn(20);
    expect(await places()).toMatchObject({ moved: 0, most: 1, inOrder: true });
    await arrow(page, "on").click();
    await front(page, "[data-entry]:not([data-look='bar'])").first().waitFor();
    const id = await take();
    await rested(page);
    const after = await places();
    expect(after).toMatchObject({ most: 1, inOrder: true, focused: id });
    expect(after.moved).toBeGreaterThan(0);
    expect(await isStillThere()).toBe(true);
    expect(await stand(page)).toMatchObject({ day: week(23), off: 0 });
  });
}, 40_000);

test.skipIf(browserName === "webkit")(
  "a finger swipes one page, however far and fast, and the browser itself snaps it",
  async () => {
    await pages.open(scene(), { width: 1024, height: 768, touch: true }, async (page) => {
      const cdp = await page.context().newCDPSession(page);
      // Each touch says when it was meant to come: on a busy machine a quick swipe would arrive as a slow one, and the
      // browser rightly takes back a slow one of less than half a page.
      const swipe = async (way: number, ms: number) => {
        const [begin, moves] = [Date.now(), Math.round(ms / 12)]; // real clock: the browser measures the speed of a touch by these time stamps
        const touch = (type: "touchStart" | "touchMove" | "touchEnd", at: number) =>
          cdp.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: type === "touchEnd" ? [] : [{ x: 550 - way / 2 + (way * at) / moves, y: 500 }],
            timestamp: (begin + at * 12) / 1000,
          });
        await touch("touchStart", 0);
        for (let at = 1; at <= moves; at++) {
          await touch("touchMove", at);
          await page.waitForTimeout(12);
        }
        await touch("touchEnd", moves + 0.5);
      };
      // the hours stand where they open, so midnight is not in the picture
      expect((await stand(page)).minute).toBeGreaterThan(400);
      let at = 0;
      for (const [way, ms] of [
        [-600, 290],
        [-300, 60],
        [-700, 60],
        [-400, 120],
        [-500, 200],
        [-700, 100],
        [-300, 120],
        [600, 290],
        [400, 60],
        [700, 60],
        [300, 120],
      ] as const) {
        await swipe(way, ms);
        await rested(page);
        at -= Math.sign(way);
        expect({ way, ms, ...(await stand(page)) }).toMatchObject({ way, ms, day: week(at), off: 0 });
      }
      await arrow(page, "on").click();
      await rested(page);
      expect(await stand(page)).toMatchObject({ day: week(at + 1), off: 0 });
      // Swipes that begin while the last one still rolls lead no further than one page each.
      for (const pause of [0, 130, 200]) {
        for (let count = 0; count < 4; count++) {
          await swipe(count === 0 ? -600 : -700, 60);
          await page.waitForTimeout(pause);
        }
        await rested(page);
        const now = await stand(page);
        const turned = (dayOfKey(now.day) - dayOfKey(week(at + 1))) / 7;
        expect({ pause, off: now.off, tooFar: turned > 4, stuck: turned < 1 }).toEqual({ pause, off: 0, tooFar: false, stuck: false });
        at += turned;
      }
    });
  },
  40_000,
);

test("a swipe of a finger leads to the page beside it at most, also one that begins while the last still rolls", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    // The browser rolls the pages: `to` in pages from the first one, with the finger down or after it has let go.
    const roll = (how: "down" | "free", to: number) =>
      page.evaluate(
        async ({ how, to }) => {
          const scroller = document.querySelector<HTMLElement>(".k2-tcal-hours-scroll")!;
          const width = document.querySelector<HTMLElement>(".k2-tcal-hour-page")!.offsetWidth;
          const touch = (type: string, touches: unknown[]) => scroller.dispatchEvent(Object.assign(new Event(type), { touches }));
          if (how === "down") touch("touchstart", [{}]);
          const from = scroller.scrollLeft;
          for (let step = 1; step <= 4; step++) {
            scroller.scrollLeft = Math.round(from + ((30 + to) * width - from) * (step / 4));
            await new Promise((done) => requestAnimationFrame(done));
          }
          if (how === "down") touch("touchend", []);
        },
        { how, to },
      );
    for (const [name, rolls, right] of [
      ["two pages far while the finger is down", [["down", 2]], 1],
      [
        "two pages far on its own",
        [
          ["down", 0.5],
          ["free", 2],
        ],
        1,
      ],
      [
        "back",
        [
          ["down", -0.4],
          ["free", -2],
        ],
        -1,
      ],
      [
        "the second begins before the first is there",
        [
          ["down", 0.6],
          ["free", 0.8],
          ["down", 1.7],
          ["free", 3],
        ],
        2,
      ],
      [
        "the second begins where the first rolled too far",
        [
          ["down", 1.3],
          ["down", 2.1],
          ["free", 3],
        ],
        2,
      ],
      [
        "three on and one back",
        [
          ["down", 0.7],
          ["down", 1.6],
          ["down", 2.8],
          ["down", 2.2],
          ["free", 1.9],
        ],
        2,
      ],
    ] as const) {
      for (const [how, to] of rolls) await roll(how, to);
      await rested(page);
      expect({ name, ...(await stand(page)) }).toMatchObject({ name, day: week(right), off: 0 });
      await page.evaluate(() => window.calendarPage.setPlace({ step: "week", date: "2028-03-08" }));
      await rested(page);
      await page.evaluate(() => window.calendarPage.setPlace({ step: "week", date: "2027-03-10" }));
      await rested(page);
    }
    // a click on an arrow has nothing to do with the swipe before it
    await roll("down", 0.6);
    await arrow(page, "on").click();
    await arrow(page, "on").click();
    await rested(page);
    expect(await stand(page)).toMatchObject({ day: week(3), off: 0 });
  });
}, 40_000);

test.skipIf(browserName === "webkit")(
  "two fingers stretch the hours, the time between them stays, and the page itself never zooms",
  async () => {
    await pages.open(scene(), { width: 1024, height: 768, touch: true }, async (page) => {
      const cdp = await page.context().newCDPSession(page);
      const pinch = async (from: readonly [number, number], to: readonly [number, number]) => {
        const touch = (type: "touchStart" | "touchMove" | "touchEnd", share: number) =>
          cdp.send("Input.dispatchTouchEvent", {
            type,
            touchPoints:
              type === "touchEnd" ? [] : [0, 1].map((id) => ({ id, x: 400 + 60 * id, y: from[id]! + (to[id]! - from[id]!) * share })),
          });
        await touch("touchStart", 0);
        for (let step = 1; step <= 12; step++) {
          await touch("touchMove", step / 12);
          await page.waitForTimeout(16);
        }
        await touch("touchEnd", 1);
        await rested(page);
      };
      const minuteAt = (y: number) =>
        page.evaluate((y) => {
          const { top, height } = document.querySelector(".k2-tcal-net")!.getBoundingClientRect();
          return ((y - top) / height) * 1440;
        }, y);
      for (const [name, from, to, grows] of [
        ["apart", [400, 440], [340, 500], true],
        ["together", [340, 500], [390, 450], false],
        // the browser would roll the hours along with a single finger that moves
        ["one of them", [360, 440], [360, 500], true],
      ] as const) {
        const [{ hour, day }, middle] = [await stand(page), (from[0] + from[1]) / 2];
        const held = await minuteAt(middle);
        await pinch(from, to);
        const now = await stand(page);
        const scale = await page.evaluate(() => window.visualViewport!.scale);
        const stays = Math.abs((((await minuteAt(middle)) - held) / 60) * now.hour) <= (name === "one of them" ? 32 : 3);
        expect({ name, scale, grows: now.hour > hour + 5, shrinks: now.hour < hour - 5, stays, day: now.day, off: now.off }).toEqual({
          name,
          scale: 1,
          grows,
          shrinks: !grows,
          stays: true,
          day,
          off: 0,
        });
      }
    });
  },
  30_000,
);

test("the keys go on in the hours after a swipe, a pull at the times, and a click on an empty whole day", async () => {
  await pages.open(scene({ opens: true, card: false }), WIDE, async (page) => {
    const focused = () =>
      page.evaluate(() => {
        const { activeElement: element } = document;
        const { day, hour, entry } = (element as HTMLElement).dataset;
        return element!.closest("[aria-hidden]") ? `hidden ${entry}` : (entry ?? (hour === undefined ? element!.tagName : `${day} hour`));
      });
    const costs = front(page, '[data-entry="costs"]');
    await costs.focus();
    await page.mouse.move(600, 500);
    // a busy machine can pause in the middle, and then two pages are right
    const turned = await swing(page, 340);
    await rested(page);
    const { day } = await stand(page);
    expect(day).toBe(week(turned));
    expect(await focused()).toBe(`${keyOfDay(dayOfKey("2027-03-10") + 7 * turned)} hour`);
    await page.keyboard.press("Enter");
    expect(await page.evaluate(() => window.calendarPage.opened)).toEqual([]);
    for (let back = 0; back < turned; back++) {
      await page.keyboard.press("k");
      await rested(page);
    }
    // a pull at the times
    await costs.focus();
    await page.mouse.move(30, 500);
    await page.mouse.down();
    await page.mouse.move(30, 560, { steps: 5 });
    await page.mouse.up();
    await rested(page);
    expect(await focused()).toBe("2027-03-10 hour");
    // and the row for whole days, where nothing stands
    await costs.focus();
    await settled(page);
    const free = (await front(page, '.k2-tcal-whole-day[data-day="2027-03-08"]').boundingBox())!;
    await page.mouse.click(free.x + free.width / 2, free.y + free.height - 3);
    expect(await focused()).toMatch(/hour$/);
    await page.keyboard.press("j");
    await rested(page);
    expect((await stand(page)).day).toBe(week(1));
  });
}, 30_000);

test("another size keeps the week and the time, and less motion stands at once", async () => {
  await pages.open(scene(), { ...WIDE, reducedMotion: "reduce" }, async (page) => {
    await arrow(page, "on").click();
    // settled: without motion the page stands with the click
    const { minute, ...there } = await stand(page);
    expect(there).toMatchObject({ day: week(1), off: 0 });
    for (const size of [
      { width: 800, height: 700 },
      { width: 1500, height: 820 },
    ]) {
      await page.setViewportSize(size);
      await rested(page);
      const now = await stand(page);
      expect({ ...size, day: now.day, off: now.off }).toEqual({ ...size, day: week(1), off: 0 });
      expect(Math.abs(now.minute - minute)).toBeLessThanOrEqual(1);
    }
  });
}, 20_000);

test("hours that were rolled by a single px at last stay where they are when the calendar gets another height", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const top = () => page.locator(SCROLLER).evaluate((scroller) => scroller.scrollTop);
    const setHeight = (height: string) =>
      page.evaluate((value) => {
        document.querySelector<HTMLElement>("#root")!.style.height = value;
      }, height);
    await page.locator(SCROLLER).hover();
    // The browser may end a longer way with a single px as well. So each roll is looked at, and not only the short ones.
    for (const by of [40, 1, -40, -1]) {
      const before = await top();
      await page.mouse.wheel(0, by);
      await rested(page);
      const at = await top();
      expect(at - before).toBe(by);
      // A line comes above the calendar and goes again.
      for (const height of ["calc(100% - 44px)", ""]) {
        await setHeight(height);
        await rested(page);
        expect({ by, height, top: await top() }).toEqual({ by, height, top: at });
      }
    }
  });
}, 30_000);
