import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs, pressAcrossRebuild, settled, waitInPage } from "../../../test/browser";
import { manyEvents, shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages, swing, swingUnevenly, swingWithHangs } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, keyOfDay } from "./days";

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
      off: Math.round((shown.getBoundingClientRect().left - left) * 10) / 10,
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

for (const step of ["week", "day"] as const) {
  test(`${step}: a place that is set out of sight shows with its time once the calendar is seen again, and nothing is told before`, async () => {
    await pages.open(scene({ step, load: [] }), WIDE, async (page) => {
      await rested(page);
      const told = () =>
        page.evaluate(() => {
          const { places, ranges, needs } = window.calendarPage;
          return { places: places.length, ranges: ranges.length, needs: needs.length, last: ranges.at(-1) };
        });
      const display = (value: string) =>
        page.evaluate((value) => {
          document.getElementById("root")!.style.display = value;
        }, value);
      const shows = async (day: string, minute: number) => {
        await rested(page);
        const now = await stand(page);
        expect({ day: now.day, off: now.off }).toEqual({ day, off: 0 });
        expect(Math.abs(now.minute - minute)).toBeLessThanOrEqual(1);
        const seen = await front(page, "[data-day]").first().boundingBox();
        expect(seen!.width).toBeGreaterThan(50);
      };
      // rolled by hand, hidden and shown: it stands where it stood
      await page.mouse.move(600, 500);
      await page.mouse.wheel(0, 90);
      await rested(page);
      const rolled = await stand(page);
      await display("none");
      await page.waitForTimeout(400);
      await display("");
      await shows(rolled.day, rolled.minute);
      for (const { date, first, minute, width } of [
        { date: "2029-06-13", first: "2029-06-11", minute: 180, width: WIDE.width },
        { date: "2029-06-20", first: "2029-06-18", minute: 480, width: WIDE.width },
        { date: "2027-03-10", first: "2027-03-08", minute: 60, width: 900 },
      ]) {
        const day = step === "week" ? first : date;
        const before = await told();
        await display("none");
        await page.waitForTimeout(50);
        await page.evaluate(([step, date, minute]) => window.calendarPage.setPlace({ step, date, minute }), [step, date, minute] as const);
        await page.setViewportSize({ width, height: WIDE.height });
        await page.waitForTimeout(400);
        expect(await told()).toEqual(before);
        await display("");
        await shows(day, minute);
        const after = await told();
        // it was told where to go, so it only says which days show
        expect({ places: after.places, last: after.last!.split(" ")[0] }).toEqual({ places: before.places, last: day });
        if (date === "2029-06-13") expect(after.needs).toBeGreaterThan(before.needs);
      }
      // the other step for the first time while nobody sees it
      const other = step === "week" ? ("day" as const) : ("week" as const);
      await display("none");
      await page.waitForTimeout(50);
      await page.evaluate((step) => window.calendarPage.setPlace({ step, date: "2028-02-16", minute: 300 }), other);
      await page.waitForTimeout(400);
      await display("");
      await shows(other === "week" ? "2028-02-14" : "2028-02-16", 300);
    });
  }, 40_000);
}

test.skipIf(browserName === "webkit")(
  "a finger swipes one page, and the browser itself snaps it",
  async () => {
    await pages.open(scene(), { width: 1024, height: 768, touch: true }, async (page) => {
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: 500 }] });
      const swipe = async (way: number) => {
        await touch("touchStart", 550 - way / 2);
        for (let at = 1; at <= 24; at++) {
          await touch("touchMove", 550 - way / 2 + (way * at) / 24);
          await page.waitForTimeout(12);
        }
        await touch("touchEnd");
      };
      // On a machine that is short of time the browser snaps late, after the calendar has come to rest by itself.
      const snapped = async () => {
        await rested(page);
        await waitInPage(page, "the browser to snap to a page", () => {
          const shown = document.querySelector(".k2-tcal-hour-page[data-front]")!.getBoundingClientRect().left;
          return Math.abs(shown - document.querySelector(".k2-tcal-times")!.getBoundingClientRect().right) < 0.05;
        });
        return (await stand(page)).day;
      };
      for (let at = 1; at <= 3; at++) {
        await swipe(-600);
        expect(await snapped()).toBe(week(at));
      }
      await swipe(600);
      expect(await snapped()).toBe(week(2));
      await arrow(page, "on").click();
      await rested(page);
      expect(await stand(page)).toMatchObject({ day: week(3), off: 0 });
    });
  },
  40_000,
);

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
