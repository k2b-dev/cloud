import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { TimeCalendarPlace } from "./types";

// An application keeps the calendar in a tab that it hides with `display: none`. The browser then ignores every scroll
// position and answers 0. Whatever happens meanwhile has to end where it does while the calendar shows.

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

type Step = "2weeks" | "3weeks" | "4weeks" | "month";
const STEPS: readonly Step[] = ["month", "4weeks", "3weeks", "2weeks"];
const START = "2027-04-14";

/** What the page can do and read, put into the page once. */
const tools = () => {
  const { calendar, setPlace } = window.calendarPage;
  const cal = calendar!;
  const root = document.querySelector<HTMLElement>("#root")!;
  const band = () => document.querySelector<HTMLElement>(".k2-tcal-band")!;
  const key = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const frame = () => new Promise(requestAnimationFrame);
  const stand = () => {
    const edge = band().getBoundingClientRect();
    const rows = [...band().querySelectorAll<HTMLElement>(".k2-tcal-week")]
      .map((row) => ({ row, box: row.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom > edge.top + 1 && box.top < edge.bottom - 1);
    return {
      step: cal.step(),
      title: document.querySelector<HTMLElement>(".k2-tcal-heading h2")!.innerText,
      names: key(cal.from()),
      shows: rows[0]?.row.dataset.week,
      weeks: rows.length,
      // `+ 0`: a hair above its place rounds to -0, which is not equal to 0.
      off: Math.round((rows[0]?.box.top ?? 0) - edge.top) + 0,
    };
  };
  /** The range that the application heard of before `ranges` was emptied. */
  let range: string | undefined;
  const hasHeard = () => {
    const { known, ranges } = window.calendarPage;
    const { from, to } = cal.visible();
    return known.step === cal.chosen() && known.date === key(cal.day()) && (ranges.at(-1) ?? range) === `${key(from)} ${key(to)}`;
  };
  /** The band stands on the week that the calendar names. WebKit does not snap, and the calendar straightens it only later. */
  const isWhole = () => {
    const { off, names, shows } = stand();
    return off === 0 && names === shows && band().dataset.free === undefined;
  };
  /** Until it stands on a whole week, nothing changes any more and the application has heard of it. */
  const rest = async () => {
    let [before, since] = ["", performance.now()];
    for (const end = since + 12_000; performance.now() < end; await wait(50)) {
      const now = JSON.stringify([stand(), band().scrollTop, band().dataset.free, window.calendarPage.places.length]);
      if (now !== before) [before, since] = [now, performance.now()];
      if (isWhole() && hasHeard() && performance.now() - since > 600) return stand();
    }
    return { ...stand(), never: "rests" };
  };
  const begin = async (step: Step, date: string) => {
    root.style.display = "";
    // Two places, because the calendar only goes to one that differs from the last one it was given.
    setPlace({ step, date: "2025-06-10" });
    await frame();
    setPlace({ step, date });
    const start = await rest();
    range = window.calendarPage.ranges.at(-1) ?? range;
    window.calendarPage.places.length = window.calendarPage.ranges.length = 0;
    return start;
  };
  const heard = () => ({
    places: window.calendarPage.places.map(([place]) => ({ ...place })),
    ranges: [...window.calendarPage.ranges],
  });
  const hide = () => {
    root.style.display = "none";
  };
  const show = () => {
    root.style.display = "";
  };
  Reflect.set(window, "tools", { begin, rest, heard, hide, show, stand, wait, frame, setPlace });
  return undefined;
};
type Stand = {
  step: string;
  title: string;
  names: string;
  shows?: string;
  weeks: number;
  off: number;
};
type Tools = {
  begin: (step: Step, date: string) => Promise<Stand>;
  rest: () => Promise<Stand>;
  heard: () => { places: TimeCalendarPlace[]; ranges: string[] };
  hide: () => void;
  show: () => void;
  stand: () => Stand;
  wait: (ms: number) => Promise<unknown>;
  frame: () => Promise<unknown>;
  setPlace: (place: TimeCalendarPlace) => void;
};
declare global {
  interface Window {
    tools: Tools;
  }
}

/** One page for each step, all at the same time. */
const inEveryStep = async (run: (page: Page, step: Step) => Promise<string[]>): Promise<string[]> => {
  const wrong = await Promise.all(
    STEPS.map(async (step) => {
      let found: string[] = [];
      await pages.open(
        { views: "real", step, date: START, events: shopEvents(), steps: STEPS },
        { width: 1126, height: 820 },
        async (page) => {
          await page.evaluate(tools);
          found = await run(page, step);
        },
      );
      return found;
    }),
  );
  return wrong.flat();
};

test("a new place, a new step or both while the calendar is hidden show what they show while it is visible", async () => {
  const wrong = await inEveryStep(async (page, step) => {
    const others = STEPS.filter((other) => other !== step);
    const cases: TimeCalendarPlace[] = [
      { step, date: "2027-04-28" },
      { step, date: "2027-06-16" },
      { step, date: "2028-06-14" },
      { step, date: "2035-04-11" },
      ...others.flatMap((other) => [
        { step: other, date: START },
        { step: other, date: "2027-06-16" },
      ]),
    ];
    return page.evaluate(
      async ({ step, start, cases }) => {
        const { begin, rest, heard, hide, show, stand, wait, frame, setPlace } = window.tools;
        const out: string[] = [];
        for (const [index, place] of cases.entries()) {
          await begin(step, start);
          setPlace(place);
          const right = JSON.stringify([await rest(), heard()]);
          // For a while, or only for the moment in which the place changes.
          for (const ms of index % 2 ? [500, 0] : [500]) {
            await begin(step, start);
            hide();
            if (ms) await wait(ms / 2);
            setPlace(place);
            if (ms) await wait(ms / 2);
            show();
            await frame();
            await frame();
            const soon = stand();
            const seen = await rest();
            const name = `${step} to ${place.step} ${place.date}, hidden for ${ms} ms`;
            if (JSON.stringify([seen, heard()]) !== right) out.push(`${name}: ${JSON.stringify([seen, heard()])} instead of ${right}`);
            // Nobody sees another week first.
            if (soon.shows !== seen.shows || soon.off !== seen.off) out.push(`${name}: ${soon.shows} and ${soon.off} px at first`);
          }
        }
        return out;
      },
      { step, start: START, cases },
    );
  });
  expect(wrong).toEqual([]);
}, 120_000);

test("a movement that hiding cuts off ends where it leads to, and the application hears of no other place", async () => {
  const wrong = await inEveryStep(async (page, step) => {
    const out: string[] = [];
    for (const move of ["wheel", "pinch in", "pinch out", "next", "today"] as const) {
      const play = async (hidden: number | undefined) => {
        const start = await page.evaluate(({ step, start }) => window.tools.begin(step, start), { step, start: START });
        if (move === "wheel") {
          await page.mouse.move(500, 400);
          for (let turn = 0; turn < 6; turn++) await page.mouse.wheel(0, 100);
        }
        // settled: the calendar gets hidden in the middle of its movement, and `rest` waits for the end
        const end = await page.evaluate(
          async ({ move, hidden }) => {
            const { rest, hide, show, wait, frame } = window.tools;
            if (move === "next") document.querySelectorAll<HTMLElement>(".k2-tcal-arrow")[1]!.click();
            if (move === "today") document.querySelector<HTMLElement>(".k2-tcal-today")!.click();
            for (let turn = 0; move.startsWith("pinch") && turn < 6; turn++) {
              if (turn) await frame();
              const deltaY = move === "pinch in" ? -6 : 6;
              const step = { ctrlKey: true, deltaY, clientX: 500, clientY: 300, bubbles: true, cancelable: true };
              document.elementFromPoint(500, 300)!.dispatchEvent(new WheelEvent("wheel", step));
            }
            if (hidden !== undefined) {
              if (hidden) await wait(hidden);
              hide();
              await wait(1000);
              show();
            }
            return rest();
          },
          { move, hidden },
        );
        return { start, end, heard: await page.evaluate(() => window.tools.heard()) };
      };
      const right = await play(undefined);
      const day = (key: string | undefined) => Date.parse(key ?? "") / 86_400_000;
      const [least, most] = [day(right.start.shows), day(right.end.shows)].sort((a, b) => a - b) as [number, number];
      for (const hidden of [0, 60, 200]) {
        const seen = await play(hidden);
        const name = `${step}, ${move}, hidden after ${hidden} ms`;
        const at = day(seen.end.shows);
        // The browser decides how far a wheel has come by then. It ends on a whole week on its way.
        const same =
          move === "wheel"
            ? at >= least && at <= most + 7 && seen.end.off === 0 && seen.end.names === seen.end.shows && !("never" in seen.end)
            : Bun.deepEquals(seen.end, right.end);
        if (!same) out.push(`${name}: ${JSON.stringify(seen.end)} instead of ${JSON.stringify(right.end)}`);
        for (const range of seen.heard.ranges) {
          const from = day(range.slice(0, 10));
          if (!(from >= least - 7 && from <= most + 7)) out.push(`${name}: the application heard of ${range}`);
        }
      }
    }
    return out;
  });
  expect(wrong).toEqual([]);
}, 180_000);
