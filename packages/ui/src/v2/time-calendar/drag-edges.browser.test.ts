import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { besideCalendar, cardOutside } from "../../../test/time-calendar-beside";
import { shopEvents } from "../../../test/time-calendar-events";
import {
  type At,
  atRest,
  atTime,
  boxes,
  changes,
  finger,
  inDay,
  inside,
  leftovers,
  newWindow,
  nextFrames,
  runClock,
  soon,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, keyOfDay } from "./days";

/** When the picture goes on below something that is held: only at an edge of the calendar, and never without a wait. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const PHONE = { width: 390, height: 780 };
type Step = "month" | "2weeks" | "week" | "day";
/** The time runs only when the test says so, so that no slow machine changes how long something is held. */
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  date: "2027-03-10",
  events: shopEvents(),
  edits: "apply",
  manual: true,
  ...rest,
});
const firstDay = async (page: Page) => keyOfDay(await page.evaluate(() => window.calendarPage.calendar!.from()));
const hoursTop = (page: Page) => page.locator(".k2-tcal-hours-scroll").evaluate((hours) => Math.round(hours.scrollTop));
/** Where the picture stands: its first day, and in the hours how far they are scrolled. */
const place = async (page: Page, step: Step) =>
  [await firstDay(page), ...(step === "week" || step === "day" ? [await hoursTop(page)] : [])].join(" ");
/** Takes something and goes to a place with it, in a few steps. Its time does not run meanwhile. */
const hold = async (page: Page, from: At, to: At) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await nextFrames(page);
};
/** Puts back what is held, and what was drawn. */
const letGo = async (page: Page) => {
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await nextFrames(page);
  await runClock(page, 400);
  await nextFrames(page);
};

/** What can be held, and where it is taken. */
const taken = (step: Step): Record<string, (page: Page) => Promise<At>> => {
  const hours = step === "week" || step === "day";
  return {
    "an event": (page) => inside(page, "costs", 20),
    "something new": (page) => (hours ? atTime(page, "2027-03-10", 12.1) : inDay(page, "2027-03-17")),
  };
};

for (const step of ["month", "2weeks", "week", "day"] as const) {
  test(`beside the calendar nothing rolls below what is held, and at its edges it does: ${step}`, async () => {
    // A list on its left, something above it, and free room on its right.
    await pages.open(scene({ step }), WIDE, async (page) => {
      await besideCalendar(page, { left: 240, top: 120, right: 90 });
      await atRest(page);
      const card = { x: 100, y: 400 };
      await cardOutside(page, card);
      const [area] = await boxes(page, ".k2-tcal-area");
      const middle = { x: (area!.left + area!.right) / 2, y: (area!.top + area!.bottom) / 2 };
      const beside: Record<string, At> = {
        "over the list on the left": { x: 100, y: 430 },
        "just left of it": { x: 236, y: middle.y },
        "above it": { x: middle.x, y: 60 },
        "on its right": { x: WIDE.width - 40, y: middle.y },
        "at a corner": { x: 230, y: WIDE.height - 5 },
      };
      const things: ReturnType<typeof taken> = { ...taken(step), "a card from outside": async () => card };
      const before = await place(page, step);
      for (const [thing, from] of Object.entries(things)) {
        for (const [where, to] of Object.entries(beside)) {
          await hold(page, await from(page), to);
          await runClock(page, 2600);
          expect({ thing, where, place: await place(page, step) }).toEqual({ thing, where, place: before });
          await letGo(page);
          expect({ thing, where, left: await soon(() => leftovers(page), []) }).toEqual({ thing, where, left: [] });
        }
        // Inside of it, close to the edge, it goes on.
        const edge = step === "month" || step === "2weeks" ? { x: middle.x, y: area!.bottom - 8 } : { x: area!.right - 5, y: middle.y };
        // The length of something new stays in its day over the hours, so there only the hours roll.
        const own = thing === "something new" && (step === "week" || step === "day") ? { x: middle.x, y: area!.bottom - 8 } : edge;
        await hold(page, await from(page), own);
        await runClock(page, 1000);
        expect({ thing, turned: (await place(page, step)) !== before }).toEqual({ thing, turned: true });
        await letGo(page);
        await page.evaluate((step) => window.calendarPage.setPlace({ step, date: "2027-03-10" }), step);
        await runClock(page, 2500);
        await nextFrames(page);
        // The hours stay where they were scrolled to, so they are put back for the next one.
        const top = Number(before.split(" ")[1] ?? 0);
        if (top) await page.locator(".k2-tcal-hours-scroll").evaluate((hours, top) => hours.scrollTo({ top }), top);
        await nextFrames(page);
        await runClock(page, 100);
        expect({ thing, back: await place(page, step) }).toEqual({ thing, back: before });
      }
      expect(await changes(page)).toEqual([]);
    });
  }, 90_000);
}

test("a calendar that gets narrower below what is held waits until the pointer is back in it, and the drag goes on", async () => {
  for (const [step, width] of [
    ["month", 390],
    ["month", 700],
    ["week", 390],
    ["week", 700],
    ["day", 390],
    ["day", 700],
  ] as const) {
    for (const how of ["the window", "only the calendar"] as const) {
      await pages.open(scene({ step }), WIDE, async (page) => {
        const name = { step, width, how };
        await hold(page, await inside(page, "costs", 20), { x: 900, y: 560 });
        await runClock(page, 60);
        if (how === "the window") await page.setViewportSize({ width, height: WIDE.height });
        else await besideCalendar(page, { right: WIDE.width - width });
        await atRest(page);
        await runClock(page, 60);
        await nextFrames(page);
        const before = await firstDay(page);
        await runClock(page, 2600);
        expect({ ...name, from: await firstDay(page) }).toEqual({ ...name, from: before });
        // The hand trembles, still beside it.
        await page.mouse.move(903, 563);
        await runClock(page, 2600);
        expect({ ...name, from: await firstDay(page) }).toEqual({ ...name, from: before });
        // Back in the calendar it goes on with the same event, and an edge counts again after its wait.
        const [target] = await boxes(
          page,
          `.k2-tcal-area [data-day="${keyOfDay(dayOfKey(before) + (step === "day" && width === 700 ? 0 : 1))}"]`,
        );
        await page.mouse.move(target!.left + target!.width / 2, target!.top + Math.min(target!.height - 4, 300), { steps: 3 });
        await nextFrames(page);
        await runClock(page, 60);
        const held = await page.locator(".k2-tcal").getAttribute("data-carrying");
        expect({ ...name, held, marks: await page.locator(".k2-tcal-mark").count() }).toEqual({ ...name, held: "move", marks: 1 });
        await page.mouse.up();
        await nextFrames(page);
        expect({ ...name, told: (await changes(page)).length, left: await leftovers(page) }).toEqual({ ...name, told: 1, left: [] });
      });
    }
  }
}, 120_000);

test("past the edge of the window the picture still turns, because the pointer cannot stand anywhere else", async () => {
  await pages.open(scene({ step: "month" }), WIDE, async (page) => {
    const before = await firstDay(page);
    await hold(page, await inside(page, "costs", 20), { x: 500, y: WIDE.height + 40 });
    await runClock(page, 600);
    expect((await firstDay(page)) > before).toBe(true);
    await letGo(page);
  });
}, 20_000);

test("over the list of a phone nothing rolls below what is held, and at the edges of its month it does", async () => {
  for (const step of ["month", "2weeks", "week"] as const) {
    await pages.open(scene({ step }), PHONE, async (page) => {
      const row = await inside(page, "costs", 60);
      const before = await firstDay(page);
      const [band] = await boxes(page, ".k2-tcal-band");
      for (const to of [row, { x: 6, y: row.y }, { x: 384, y: row.y }, { x: 200, y: 760 }]) {
        await hold(page, row, { x: to.x + 5, y: to.y + 5 });
        await runClock(page, 2600);
        expect({ step, to, from: await firstDay(page) }).toEqual({ step, to, from: before });
        await letGo(page);
      }
      await hold(page, row, step === "week" ? { x: band!.right - 6, y: band!.top + 20 } : { x: 200, y: band!.bottom - 6 });
      await runClock(page, 600);
      expect({ step, turned: (await firstDay(page)) > before }).toEqual({ step, turned: true });
      await letGo(page);
      expect([await changes(page), await soon(() => leftovers(page), [])]).toEqual([[], []]);
    });
  }
}, 60_000);

/** The edges at which each picture goes on, and how long it waits there. */
const EDGES: { step: Step; edge: string; wait: number; at: (box: { left: number; right: number; top: number; bottom: number }) => At }[] = [
  { step: "month", edge: "lower", wait: 430, at: ({ bottom }) => ({ x: 500, y: bottom - 8 }) },
  { step: "month", edge: "upper", wait: 430, at: ({ top }) => ({ x: 500, y: top + 8 }) },
  { step: "2weeks", edge: "lower", wait: 430, at: ({ bottom }) => ({ x: 500, y: bottom - 8 }) },
  { step: "week", edge: "right", wait: 800, at: ({ right, top }) => ({ x: right - 2, y: top + 300 }) },
  { step: "day", edge: "right", wait: 800, at: ({ right, top }) => ({ x: right - 2, y: top + 300 }) },
];

for (const { step, edge, wait, at } of EDGES) {
  test(`every drag waits at the ${edge} edge before the picture goes on, however the last one ended there: ${step}`, async () => {
    const hours = step === "week" || step === "day";
    for (const ends of ["let go", "Escape", "a lost pointer"] as const) {
      for (const next of ["an event", "something new", "a card from outside"] as const) {
        // Over the hours the length of something new never leaves its day.
        if (hours && next === "something new") continue;
        const name = { ends, next };
        const crowd = { id: "wide", title: "Lange Reise", start: "2027-01-01", end: "2027-09-01", tone: "red" } as const;
        await pages.open(scene({ step, events: hours ? shopEvents() : [crowd] }), WIDE, async (page) => {
          const box = (await boxes(page, hours ? ".k2-tcal-hours-scroll" : ".k2-tcal-band"))[0]!;
          const spot = at(box);
          await cardOutside(page, spot);
          await page.locator("#outside").evaluate((card) => (card.style.display = "none"));
          const start = hours ? await inside(page, "costs", 20) : await inside(page, "wide", 60);
          await hold(page, start, spot);
          // Long enough for the fast pace of the weeks, which begins with the fifth one. The hours have turned twice then,
          // and most of the wait for the third page is over.
          await runClock(page, hours ? 2200 : 2800);
          await nextFrames(page);
          if (ends === "Escape") await page.keyboard.press("Escape");
          if (ends === "a lost pointer") {
            await page.evaluate(() =>
              document.querySelector(".k2-tcal")!.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true })),
            );
          }
          await page.mouse.up();
          await nextFrames(page);
          const stood = await firstDay(page);
          if (next === "a card from outside") await page.locator("#outside").evaluate((card) => (card.style.display = ""));
          if (next === "an event") {
            // It lies exactly below the pointer, and goes on over the edge.
            const key = stood;
            const events = hours
              ? [
                  {
                    id: "next",
                    title: "Der nächste",
                    start: `${keyOfDay(dayOfKey(key) - 7)}T00:00`,
                    end: `${keyOfDay(dayOfKey(key) + 14)}T00:00`,
                  },
                ]
              : [{ id: "next", title: "Der nächste", start: "2027-01-01", end: "2027-12-01" }];
            await page.evaluate((events) => window.calendarPage.setEvents(events), events);
          } else await page.evaluate(() => window.calendarPage.setEvents([]));
          await nextFrames(page);
          // The bar lies at the top of its row, so it is taken there and goes the short way to the edge.
          const from =
            next !== "an event"
              ? spot
              : // settled: the press takes what lies there at this moment, and nothing moves because the time stands still
                await page.evaluate(
                  ({ spot, top, bottom }) => {
                    const isIt = (y: number) => document.elementFromPoint(spot.x, y)?.closest("[data-entry='next']");
                    const rows = Array.from({ length: Math.floor(bottom - top) - 1 }, (_, at) => top + at + 1).filter(isIt);
                    return { x: spot.x, y: rows.sort((a, b) => Math.abs(a - spot.y) - Math.abs(b - spot.y))[0] ?? spot.y };
                  },
                  { spot, top: box.top, bottom: box.bottom },
                );
          await page.mouse.move(from.x, from.y);
          await page.mouse.down();
          await page.mouse.move(spot.x - 5, spot.y, { steps: 2 });
          await nextFrames(page);
          expect({ ...name, held: await page.locator(".k2-tcal").getAttribute("data-carrying") }).toEqual({
            ...name,
            held: next === "something new" ? "new" : "move",
          });
          await runClock(page, wait - 40);
          expect({ ...name, from: await firstDay(page) }).toEqual({ ...name, from: stood });
          await runClock(page, 80);
          const first = await firstDay(page);
          expect({ ...name, turned: first !== stood }).toEqual({ ...name, turned: true });
          // The second one does not come sooner than after the usual pace: the speed of the last drag is gone too.
          await runClock(page, hours ? 700 : 300);
          expect({ ...name, from: await firstDay(page) }).toEqual({ ...name, from: first });
          await letGo(page);
          expect({ ...name, left: await soon(() => leftovers(page), []), window: await newWindow(page) }).toEqual({
            ...name,
            left: [],
            window: undefined,
          });
        });
      }
    }
  }, 120_000);
}

test("coming back to an edge from beside the calendar waits again", async () => {
  await pages.open(scene({ step: "month" }), WIDE, async (page) => {
    await besideCalendar(page, { left: 240 });
    await atRest(page);
    const [band] = await boxes(page, ".k2-tcal-band");
    const [inIt, out] = [
      { x: 246, y: band!.bottom - 8 },
      { x: 200, y: band!.bottom - 8 },
    ];
    await hold(page, await inside(page, "costs", 20), inIt);
    await runClock(page, 400);
    const before = await firstDay(page);
    await page.mouse.move(out.x, out.y);
    await runClock(page, 400);
    await page.mouse.move(inIt.x, inIt.y);
    await runClock(page, 400);
    expect(await firstDay(page)).toBe(before);
    await runClock(page, 80);
    expect((await firstDay(page)) > before).toBe(true);
    await letGo(page);
  });
}, 20_000);

test("the hours at the upper and lower edge begin with every drag as with the first one", async () => {
  await pages.open(scene({ step: "week" }), WIDE, async (page) => {
    const [hours, head] = [(await boxes(page, ".k2-tcal-hours-scroll"))[0]!, (await boxes(page, ".k2-tcal-heads[data-front]"))[0]!];
    const middle = await hoursTop(page);
    const pulled: Record<string, number[]> = { lower: [], upper: [] };
    for (const [edge, y] of [
      ["lower", hours.bottom - 6],
      ["upper", head.bottom + 6],
    ] as const) {
      for (const ends of ["let go", "Escape", "let go"] as const) {
        await page.locator(".k2-tcal-hours-scroll").evaluate((one, top) => one.scrollTo({ top }), middle);
        await nextFrames(page);
        // Another one each time, because the last one stays where it was put.
        const id = `${edge} ${pulled[edge]!.length}`;
        await page.evaluate(
          (id) => window.calendarPage.setEvents([{ id, title: id, start: "2027-03-10T09:30", end: "2027-03-10T11:00" }]),
          id,
        );
        await nextFrames(page);
        await hold(page, await inside(page, id, 20), { x: 560, y });
        await runClock(page, 160);
        pulled[edge]!.push((await hoursTop(page)) - middle);
        await runClock(page, 400);
        if (ends === "Escape") await page.keyboard.press("Escape");
        await page.mouse.up();
        await nextFrames(page);
        await runClock(page, 400);
      }
    }
    const [lower, upper] = [pulled.lower!, pulled.upper!];
    expect([lower[0]! > 0, upper[0]! < 0]).toEqual([true, true]);
    expect(pulled).toEqual({ lower: lower.map(() => lower[0]!), upper: upper.map(() => upper[0]!) });
  });
}, 30_000);

test("a finger that holds an event of the list of a phone rolls nothing until it is at the month", async () => {
  await pages.open(scene({ step: "month" }), { ...PHONE, touch: true }, async (page) => {
    const row = await inside(page, "costs", 60);
    const before = await firstDay(page);
    await finger(page, "pointerdown", row);
    await runClock(page, 400);
    expect(await page.locator(".k2-tcal").getAttribute("data-carrying")).toBe("move");
    await runClock(page, 2600);
    expect(await firstDay(page)).toBe(before);
    const goal = await page.locator('.k2-tcal-area [data-day="2027-03-17"]').boundingBox();
    const at = { x: goal!.x + goal!.width / 2, y: goal!.y + goal!.height / 2 };
    await finger(page, "pointermove", at);
    await runClock(page, 60);
    await finger(page, "pointerup", at);
    await nextFrames(page);
    expect(await changes(page)).toEqual(["move costs 2027-03-17T08:30 2027-03-17T10:00"]);
  });
}, 20_000);
