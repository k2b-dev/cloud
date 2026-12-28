import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import type { TimeCalendarEvent, TimeCalendarPlace } from "./types";

/**
 * Day and week while the page hides the calendar, such as in a closed tab of it. Then nothing has a size and the browser
 * scrolls nowhere. The first frame that shows again has to stand where a calendar stands that was never hidden.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
type HourStep = "day" | "week";
const STEPS: readonly HourStep[] = ["week", "day"];

/** What the page can do and read, put into the page once. */
const tools = () => {
  const root = document.querySelector<HTMLElement>("#root")!;
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  const hide = () => {
    root.style.display = "none";
  };
  const stand = () => {
    const { calendar } = window.calendarPage;
    const net = document.querySelector<HTMLElement>(".k2-tcal-net")!.getBoundingClientRect();
    const scroller = document.querySelector<HTMLElement>(".k2-tcal-hours-scroll")!;
    const shown = document.querySelector<HTMLElement>(".k2-tcal-hour-page[data-front]")!;
    const left = document.querySelector<HTMLElement>(".k2-tcal-times")!.getBoundingClientRect().right;
    const hour = net.height / 24;
    const numbers = [calendar!.minute, calendar!.hourHeight(), hour, scroller.scrollTop];
    return {
      title: document.querySelector<HTMLElement>(".k2-tcal-heading h2")!.innerText,
      step: document.querySelector<HTMLElement>(".k2-tcal")!.dataset.step,
      day: shown.querySelector<HTMLElement>("[data-day]")!.dataset.day!,
      // px beside its place. `+ 0`: a hair to the left of it rounds to -0, which is not equal to 0.
      off: Math.round(shown.getBoundingClientRect().left - left) + 0,
      hour: Math.round(hour * 10) / 10,
      minute: Math.round((scroller.scrollTop / hour) * 60),
      entries: [...shown.querySelectorAll<HTMLElement>("[data-entry]")].map((entry) => {
        const box = entry.getBoundingClientRect();
        return `${entry.innerText.replace(/\s+/g, " ")} ${[box.left, box.width, box.height].map(Math.round).join(" ")}`;
      }),
      // Pages that a finger swipes do not snap any more.
      free: scroller.dataset.free !== undefined,
      isNumber: numbers.every(Number.isFinite) && !root.outerHTML.includes("NaN"),
    };
  };
  /** Shows the calendar and says what stands in the first frame that someone sees. */
  const show = async () => {
    root.style.display = "";
    for (let count = 0; count < 2; count++) await frame();
    return stand();
  };
  /** Until nothing changes any more. */
  const rest = async () => {
    const now = () => JSON.stringify([stand(), window.calendarPage.places.length, window.calendarPage.ranges.length]);
    let [before, since] = [now(), performance.now()];
    for (const end = since + 6000; performance.now() < end; await wait(30)) {
      if (now() !== before) [before, since] = [now(), performance.now()];
      if (performance.now() - since > 500) return stand();
    }
    throw new Error(`the hours never rested: ${before}`);
  };
  const heard = () => {
    const { places, ranges, needs } = window.calendarPage;
    return [places.length, ranges.length, needs.length];
  };
  Reflect.set(window, "hoursTools", { wait, frame, hide, show, stand, rest, heard });
};
type Stand = {
  title: string;
  step?: string;
  day: string;
  off: number;
  hour: number;
  minute: number;
  entries: string[];
  free: boolean;
  isNumber: boolean;
};
type HoursTools = {
  wait: (ms: number) => Promise<unknown>;
  frame: () => Promise<unknown>;
  hide: () => void;
  show: () => Promise<Stand>;
  stand: () => Stand;
  rest: () => Promise<Stand>;
  heard: () => number[];
};
declare global {
  interface Window {
    hoursTools: HoursTools;
  }
}
const rest = async (page: Page) => {
  await settled(page);
  return page.evaluate(() => window.hoursTools.rest());
};
const hide = (page: Page) => page.evaluate(() => window.hoursTools.hide());
const show = (page: Page) => page.evaluate(() => window.hoursTools.show());
const heard = (page: Page) => page.evaluate(() => window.hoursTools.heard());

/** The browser rounds the px it scrolls by, and that is less than two minutes. */
const isSame = (seen: Stand, right: Stand) =>
  Math.abs(seen.minute - right.minute) <= 1 && Bun.deepEquals({ ...seen, minute: 0 }, { ...right, minute: 0 });
const scene = (rest: CalendarScene): CalendarScene => ({ views: "real", date: "2027-03-10", events: shopEvents(), ...rest });

test("the time does not go on in a hidden calendar, and is right in the first frame that shows", async () => {
  for (const step of STEPS) {
    await pages.open(scene({ step, manual: true }), WIDE, async (page) => {
      const seen = await page.evaluate(async () => {
        const root = document.querySelector<HTMLElement>("#root")!;
        const frame = () => new Promise((done) => requestAnimationFrame(done));
        const time = () => document.querySelector<HTMLElement>(".k2-tcal-times > b")!.textContent;
        const run = () => window.calendarPage.clock!.run(61_000);
        const before = time();
        run();
        const shown = time();
        root.style.display = "none";
        await frame();
        await frame();
        let changes = 0;
        const watch = new MutationObserver((records) => {
          changes += records.length;
        });
        watch.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
        for (let turn = 0; turn < 3; turn++) {
          run();
          await frame();
        }
        watch.disconnect();
        root.style.display = "";
        await frame();
        await frame();
        return { before, shown, changes, after: time() };
      });
      expect({ step, ...seen }).toEqual({ step, before: "10:24", shown: "10:25", changes: 0, after: "10:28" });
    });
  }
}, 20_000);

type Change = {
  name: string;
  rolled?: number;
  place?: TimeCalendarPlace;
  events?: TimeCalendarEvent[];
  size?: { width: number; height: number };
  /** Hidden, changed and shown again before the browser draws a single frame. */
  atOnce?: boolean;
};
const changesOf = (step: HourStep, other: HourStep): Change[] => [
  { name: "nothing, but rolled", rolled: 90 },
  { name: "another time", place: { step, date: "2027-03-10", minute: 330 } },
  { name: "a place", place: { step, date: "2027-03-17" } },
  { name: "a place at once", place: { step, date: "2027-04-14", minute: 120 }, atOnce: true },
  { name: "a place far away", place: { step, date: "2035-06-13", minute: 60 } },
  { name: "a place back", place: { step, date: "2027-03-10", minute: 420 } },
  { name: "a height of an hour", place: { step, date: "2027-03-10", minute: 420, hourHeight: 90 } },
  { name: "a height of an hour at once", place: { step, date: "2027-03-10", minute: 480, hourHeight: 60 }, atOnce: true },
  // Only the flatter calendar has room for this time at its upper edge.
  { name: "a late time and a height", place: { step, date: "2027-03-11", minute: 900 }, size: { width: 1126, height: 540 } },
  { name: "a width", size: { width: 900, height: 820 } },
  { name: "the other step", place: { step: other, date: "2028-02-16", minute: 300 } },
  { name: "the first step at once", place: { step, date: "2027-03-10", minute: 360 }, atOnce: true },
  { name: "events", events: [...shopEvents(), { id: "new", title: "Neu", start: "2027-03-10T07:00", end: "2027-03-10T08:30" }] },
  {
    name: "everything",
    place: { step: other, date: "2027-03-11", minute: 540, hourHeight: 75 },
    events: shopEvents(),
    size: WIDE,
  },
];

for (const step of STEPS) {
  const changes = changesOf(step, step === "week" ? "day" : "week");
  test(`${step}: what changes while it is hidden stands in the first frame that shows, and nothing is told or asked before`, async () => {
    const start = scene({ step, load: [] });
    const roll = async (page: Page, way: number) => {
      await page.mouse.move(600, 500);
      await page.mouse.wheel(0, way);
      await rest(page);
    };
    const apply = ({ place, events }: Change) => {
      if (events) window.calendarPage.setEvents(events);
      if (place) window.calendarPage.setPlace(place);
    };
    const range = (page: Page) => page.evaluate(() => window.calendarPage.ranges.at(-1));
    // The same changes in a calendar that shows all the time tell what has to stand there.
    const right: { stand: Stand; range?: string }[] = [];
    const never = pages.open(start, WIDE, async (page) => {
      await page.evaluate(tools);
      right.push({ stand: await rest(page), range: await range(page) });
      for (const change of changes) {
        if (change.rolled) await roll(page, change.rolled);
        if (change.size) await page.setViewportSize(change.size);
        await rest(page);
        await page.evaluate(apply, change);
        right.push({ stand: await rest(page), range: await range(page) });
      }
    });
    const seen: { name: string; first: Stand; later: Stand; range?: string; told: number[]; before: number[] }[] = [];
    const early = async (page: Page) => {
      await page.evaluate(tools);
      await hide(page);
    };
    const hidden = pages.open(
      start,
      WIDE,
      async (page) => {
        await page.waitForTimeout(300);
        const told = await heard(page);
        const first = await show(page);
        seen.push({ name: "opened", first, later: await rest(page), range: await range(page), told, before: [0, 0, 0] });
        for (const change of changes) {
          if (change.rolled) await roll(page, change.rolled);
          const before = await heard(page);
          let [told, first] = [before, undefined as Stand | undefined];
          if (change.atOnce) {
            first = await page.evaluate((place) => {
              window.hoursTools.hide();
              window.calendarPage.setPlace(place);
              return window.hoursTools.show();
            }, change.place!);
          } else {
            await hide(page);
            await page.waitForTimeout(50);
            if (change.size) await page.setViewportSize(change.size);
            await page.evaluate(apply, change);
            await page.waitForTimeout(400);
            told = await heard(page);
            first = await show(page);
          }
          seen.push({ name: change.name, first, later: await rest(page), range: await range(page), told, before });
        }
      },
      { early },
    );
    await Promise.all([never, hidden]);
    const wrong = seen.flatMap(({ name, first, later, range, told, before }, at) => {
      const { stand, range: rightRange } = right[at]!;
      return [
        ...(isSame(first, stand) ? [] : [{ name, first, stand }]),
        ...(isSame(later, stand) ? [] : [{ name, later, stand }]),
        ...(range === rightRange ? [] : [{ name, range, rightRange }]),
        ...(Bun.deepEquals(told, before) ? [] : [{ name, told, before }]),
      ];
    });
    expect(wrong).toEqual([]);
    expect(right.every(({ stand }) => stand.isNumber && stand.off === 0)).toBe(true);
    expect(seen).toHaveLength(changes.length + 1);
  }, 60_000);
}

type Move = "arrow" | "today" | "usual height" | "pinch" | "pull" | "swipe" | "wheel";
/** One page for each group, all at the same time. */
const MOVES: readonly (readonly Move[])[] = [
  ["arrow", "swipe"],
  ["today", "wheel"],
  ["usual height", "pinch", "pull"],
];

/** Begins a movement and hides the calendar in the middle of it. Without `hidden` it shows all the time. */
const play = async (page: Page, step: HourStep, move: Move, hidden?: { after: number; ms: number }) => {
  await page.mouse.move(600, 500);
  const start = await page.evaluate(
    async ([step, date]) => {
      const { hoursTools, calendarPage } = window;
      // Two places, because the calendar only goes to one that differs from the last one it was given.
      calendarPage.setPlace({ step, date: "2026-10-14", minute: 0, hourHeight: 60 });
      await hoursTools.frame();
      calendarPage.setPlace({ step, date, minute: 30, hourHeight: 80 });
      const start = await hoursTools.rest();
      calendarPage.places.length = calendarPage.ranges.length = 0;
      return start;
    },
    [step, step === "week" ? "2027-03-17" : "2027-03-11"] as const,
  );
  if (move === "pull") {
    await settled(page);
    const times = (await page.locator(".k2-tcal-times").boundingBox())!;
    await page.mouse.move(times.x + 10, 400);
    await page.mouse.down();
    await page.mouse.move(times.x + 10, 380, { steps: 2 });
    await page.mouse.move(times.x + 10, 360, { steps: 2 });
  }
  if (move === "wheel") for (let turn = 0; turn < 4; turn++) await page.mouse.wheel(0, 60);
  // settled: the calendar gets hidden in the middle of its movement, and `rest` waits for the end
  const first = await page.evaluate(
    async ({ move, hidden }) => {
      const { hide, show, wait, frame } = window.hoursTools;
      const at = { clientX: 600, clientY: 400, bubbles: true, cancelable: true };
      if (move === "arrow") document.querySelectorAll<HTMLElement>(".k2-tcal-arrow")[1]!.click();
      if (move === "today") document.querySelector<HTMLElement>(".k2-tcal-today")!.click();
      if (move === "usual height") {
        document.querySelector(".k2-tcal-times")!.dispatchEvent(new MouseEvent("dblclick", { ...at, clientX: 10 }));
      }
      for (let turn = 0; (move === "pinch" || move === "swipe") && turn < 6; turn++) {
        if (turn) await frame();
        const way = move === "pinch" ? { ctrlKey: true, deltaY: 4 } : { deltaX: 30 };
        document.elementFromPoint(600, 400)!.dispatchEvent(new WheelEvent("wheel", { ...at, ...way }));
      }
      if (!hidden) return undefined;
      if (hidden.after) await wait(hidden.after);
      hide();
      if (hidden.ms) await wait(hidden.ms);
      else for (let count = 0; count < 2; count++) await frame();
      return show();
    },
    { move, hidden },
  );
  if (move === "pull") await page.mouse.up();
  const end = await rest(page);
  const told = await page.evaluate(() => {
    const { places, ranges, known } = window.calendarPage;
    return { minutes: places.map(([place]) => place.minute), days: ranges.map((range) => range.slice(0, 10)), known: { ...known } };
  });
  return { start, first, end, told };
};

for (const step of STEPS) {
  test(`${step}: hidden in the middle of a movement, it stands at the end of it in the first frame that shows`, async () => {
    const wrong: unknown[] = [];
    const run = (moves: readonly Move[]) =>
      pages.open(scene({ step }), WIDE, async (page) => {
        await page.evaluate(tools);
        for (const move of moves) {
          const right = await play(page, step, move);
          // The movement leads somewhere, or the rest would say nothing.
          expect({ move, moves: !isSame(right.start, right.end) }).toEqual({ move, moves: true });
          for (const hidden of [
            { after: 0, ms: 0 },
            { after: 60, ms: 0 },
            { after: 0, ms: 500 },
            { after: 60, ms: 500 },
          ]) {
            const seen = await play(page, step, move, hidden);
            const { first, end, told } = seen;
            const note = (what: string) => wrong.push({ move, ...hidden, what, first, end, right: right.end, told });
            if (!first!.isNumber || !end.isNumber || told.minutes.some((minute) => !Number.isFinite(minute))) note("no number");
            if (first!.off !== 0 || end.off !== 0) note("between two pages");
            // Fingers still stretch the hours when it shows at once, and the pointer at the times is pressed until the end.
            const goesOn = move === "pull" || (move === "pinch" && hidden.ms === 0);
            if (!goesOn && !isSame(first!, end)) note("moves after it shows");
            if (goesOn && Math.abs(first!.hour - end.hour) > 1) note("another height of an hour first");
            if (told.days.some((day) => day !== right.start.day && day !== right.end.day)) note("told of other days");
            if (told.known.date === undefined || !(told.known.step === step)) note("told of another step");
            // The browser decides how far a wheel has come, and a swipe that was not let go yet turns nothing.
            const between = end.minute >= right.start.minute - 1 && end.minute <= right.end.minute + 1;
            const ends =
              move === "wheel"
                ? between && end.day === right.end.day
                : isSame(end, right.end) || (move === "swipe" && hidden.ms === 0 && isSame(end, right.start));
            if (!ends) note("ends elsewhere");
          }
        }
      });
    await Promise.all(MOVES.map(run));
    expect(wrong).toEqual([]);
  }, 60_000);
}

test("hidden right after it rolled, the heads still grow with a new entry for a whole day", async () => {
  await pages.open(scene({ step: "week", events: [] }), WIDE, async (page) => {
    await page.evaluate(tools);
    const head = () => page.locator(".k2-tcal-hours-head").evaluate((element) => element.getBoundingClientRect().height);
    await page.mouse.move(600, 500);
    await page.mouse.wheel(0, 60);
    await page.evaluate(async () => {
      await window.hoursTools.wait(60);
      window.hoursTools.hide();
      await window.hoursTools.frame();
      await window.hoursTools.frame();
      await window.hoursTools.show();
    });
    await rest(page);
    const before = await head();
    await page.evaluate(() =>
      window.calendarPage.setEvents([
        { id: "a", title: "Messe", start: "2027-03-09", end: "2027-03-12" },
        { id: "b", title: "Aufbau", start: "2027-03-09", end: "2027-03-12" },
      ]),
    );
    await rest(page);
    expect(await head()).toBeGreaterThan(before + 10);
  });
});

test("hours that show for the first time while nobody sees them open where they always do", async () => {
  const [seen, hidden] = await Promise.all(
    [false, true].map(async (hides) => {
      let opened: Stand | undefined;
      await pages.open(scene({ step: "month" }), WIDE, async (page) => {
        await page.evaluate(tools);
        if (hides) await hide(page);
        await page.evaluate(() => window.calendarPage.setPlace({ step: "week", date: "2027-03-10" }));
        await page.waitForTimeout(400);
        opened = await show(page);
      });
      return opened!;
    }),
  );
  expect(hidden).toEqual(seen!);
});
