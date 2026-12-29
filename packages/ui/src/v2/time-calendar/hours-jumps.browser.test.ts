import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { atTime, changes, inside, leftovers, pull, soon } from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import { keyOfDay } from "./days";
import type { TimeCalendarPlace } from "./types";

/**
 * A jump in the middle of a gesture, or while the browser still snaps after one. It ends whatever moves the calendar, and
 * what was asked for stands until a new gesture begins. The fingers are real ones, which only Chromium lets a test send.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

type Step = "week" | "day" | "month";
const TOUCH = { width: 1024, height: 768, touch: true };
const START: Record<Step, TimeCalendarPlace> = {
  week: { step: "week", date: "2027-03-10", hourHeight: 60, minute: 480 },
  day: { step: "day", date: "2027-03-10", hourHeight: 60, minute: 480 },
  month: { step: "month", date: "2027-03-10" },
};
const NEAR: Record<Step, TimeCalendarPlace> = {
  week: { step: "week", date: "2027-03-24", hourHeight: 60, minute: 600 },
  day: { step: "day", date: "2027-03-12", hourHeight: 60, minute: 600 },
  month: { step: "month", date: "2027-04-14" },
};
const FAR: Record<Step, TimeCalendarPlace> = {
  week: { step: "week", date: "2027-06-02", hourHeight: 80, minute: 600 },
  day: { step: "day", date: "2027-06-02", hourHeight: 80, minute: 600 },
  month: { step: "month", date: "2027-09-15" },
};
const FIRST: Record<string, string> = {
  "week 2027-03-10": "2027-03-08",
  "week 2027-03-24": "2027-03-22",
  "week 2027-06-02": "2027-05-31",
  "month 2027-03-10": "2027-03-01",
  "month 2027-04-14": "2027-03-29",
  "month 2027-09-15": "2027-08-30",
};
const firstOf = ({ step, date }: TimeCalendarPlace) => FIRST[`${step} ${date}`] ?? date;

/** Runs in the page: what stands in the picture. */
const look = () => {
  const scroller = document.querySelector<HTMLElement>(".k2-tcal-hours-scroll, .k2-tcal-band")!;
  const box = scroller.getBoundingClientRect();
  const net = document.querySelector(".k2-tcal-net")?.getBoundingClientRect().height;
  const shown = [...document.querySelectorAll<HTMLElement>(".k2-tcal-hour-page[data-front], .k2-tcal-week")]
    .map((part) => ({ part, box: part.getBoundingClientRect() }))
    .filter((one) => net || one.box.bottom > box.top + 1)
    .sort((a, b) => a.box.top - b.box.top)[0]!;
  const edge = net ? document.querySelector(".k2-tcal-times")!.getBoundingClientRect().right : box.top;
  return {
    step: document.querySelector<HTMLElement>(".k2-tcal")!.dataset.step!,
    day: shown.part.querySelector<HTMLElement>("[data-day]")!.dataset.day!,
    // `+ 0`: a hair before its place rounds to -0, which is not equal to 0.
    off: Math.round((net ? shown.box.left : shown.box.top) - edge) + 0,
    ...(net && { hour: Math.round(net / 24), minute: Math.round((scroller.scrollTop / net) * 1440) }),
  };
};
type Look = ReturnType<typeof look>;

type Act = { click?: string; key?: string; place?: TimeCalendarPlace };
type Played = Look & { before: number; asked: number; strays: number };
/**
 * Runs in the page: waits, jumps and looks until nothing has moved for a while and nothing is held any more. `before` and
 * `asked`: the first day the calendar named right before the jump and with it. `strays`: the frames in which it stood anywhere else than in the end.
 */
const play = async ({ act, after }: { act: Act; after: number | "rest" }): Promise<Played> => {
  const look: () => Look = Reflect.get(window, "look");
  const scroller = () => document.querySelector<HTMLElement>(".k2-tcal-hours-scroll, .k2-tcal-band")!;
  const at = () => `${scroller().scrollLeft} ${scroller().scrollTop} ${scroller().scrollHeight}`;
  const rested = async () => {
    const seen: string[] = [];
    const begin = performance.now();
    for (let since = begin; performance.now() - since < 320 || "free" in scroller().dataset || "held" in scroller().dataset; ) {
      if (performance.now() - begin > 6000) throw new Error(`never rested: ${at()} ${JSON.stringify(scroller().dataset)}`);
      await new Promise(requestAnimationFrame);
      if (at() !== seen.at(-1)) since = performance.now();
      seen.push(at());
    }
    return seen;
  };
  if (after === "rest") await rested();
  else await new Promise((done) => setTimeout(done, after));
  const before = window.calendarPage.calendar!.from();
  if (act.click) document.querySelector<HTMLElement>(act.click)!.click();
  if (act.place) window.calendarPage.setPlace(act.place);
  if (act.key) {
    const focus = document.querySelector<HTMLElement>(".k2-tcal-area [tabindex='0']")!;
    focus.dispatchEvent(new KeyboardEvent("keydown", { key: act.key, bubbles: true, cancelable: true }));
  }
  const asked = window.calendarPage.calendar!.from();
  const seen = await rested();
  return { ...look(), before, asked, strays: seen.filter((one) => one !== seen.at(-1)).length };
};
const opened = (step: Step, size: Parameters<CalendarPages["open"]>[1], run: (page: Page) => Promise<void>, edits?: "wait") =>
  pages.open({ views: "real", events: shopEvents(), step, date: "2027-03-10", edits }, size, async (page) => {
    await page.evaluate(`window.look = ${look}; window.play = ${play}`);
    await run(page);
  });
const played = (page: Page, act: Act, after: number | "rest" = 0) =>
  page.evaluate(({ act, after }): Promise<Played> => Reflect.get(window, "play")({ act, after }), { act, after });

/** One finger or two, given where they are at a share of their way from 0 to 1. */
const fingers = async (page: Page) => {
  const cdp = await page.context().newCDPSession(page);
  return async (way: (share: number) => { x: number; y: number }[], ms: number, middle?: () => Promise<unknown>) => {
    // Each touch says when it was meant to come: on a busy machine a quick swipe would arrive as a slow one.
    const [begin, moves] = [Date.now(), Math.round(ms / 12)]; // real clock: the browser measures the speed of a touch by these time stamps
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", at: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : way(at / moves).map((point, id) => ({ id, ...point })),
        ...(!middle && { timestamp: (begin + at * 12) / 1000 }),
      });
    await touch("touchStart", 0);
    for (let at = 1; at <= moves; at++) {
      await touch("touchMove", at);
      if (at === Math.round(moves / 2)) await middle?.();
      await page.waitForTimeout(12);
    }
    await touch("touchEnd", moves + 0.5);
  };
};
/** A swipe to the next page, in the month to later weeks. */
const onwards = (step: Step) => (share: number) => [step === "month" ? { x: 500, y: 600 - 300 * share } : { x: 760 - 500 * share, y: 500 }];

/** In ms after the finger let go. The month takes the longest to rest, so it gets every second one. */
const DELAYS = [0, 40, 80, 130, 200, 300, 500];
const delaysOf = (step: Step) => (step === "month" ? DELAYS.filter((_, at) => at % 2 === 0) : DELAYS);
/**
 * `from`: where the swipe begins. `day`: the first one that has to show, or `turn`: so many pages from the one the title
 * named when the jump came, because right after a swipe that depends on how far it has led by then.
 */
const JUMPS: Record<string, { act: Act; from?: string; day?: string; turn?: 1 | -1; steps?: readonly Step[]; jumps?: boolean }> = {
  "Today, near": { act: { click: ".k2-tcal-today" }, day: "2027-03-10" },
  "Today, far": { act: { click: ".k2-tcal-today" }, from: "2027-04-14", day: "2027-03-10" },
  h: { act: { key: "h" }, day: "2027-03-10" },
  "the arrow on": { act: { click: ".k2-tcal-arrow:last-child" }, turn: 1 },
  "the arrow back": { act: { click: ".k2-tcal-arrow" }, turn: -1 },
  j: { act: { key: "j" }, turn: 1 },
  "the step Day": { act: { click: '.k2-tcal-step[data-step="day"]' }, steps: ["week", "month"], jumps: true },
};

for (const step of ["week", "day", "month"] as const) {
  test.skipIf(browserName === "webkit")(
    `${step}: a jump after a swipe of a finger shows what was asked for, however early it comes`,
    async () => {
      const wrong: string[] = [];
      const cases = [
        ...Object.entries(JUMPS).filter(([, { steps }]) => !steps || steps.includes(step)),
        ["a near place", { act: { place: NEAR[step] }, day: NEAR[step].date, jumps: true }],
        ["a far place", { act: { place: FAR[step] }, day: FAR[step].date, jumps: true }],
      ] as [string, (typeof JUMPS)[string]][];
      const lane = () =>
        opened(step, TOUCH, async (page) => {
          const swipe = await fingers(page);
          for (let next = cases.shift(); next; next = cases.shift()) {
            const [name, { act, from = "2027-03-10", day, turn, jumps }] = next;
            let wanted: Record<string, unknown> | undefined;
            for (const after of ["rest", ...delaysOf(step)] as const) {
              await played(page, { place: { ...START[step], date: from } });
              await swipe(onwards(step), 130);
              const { before, asked, strays, ...now } = await played(page, act, after);
              // Without a pause between them, the same as after a long one.
              wanted ??= { ...now, off: 0, ...(day && { day: firstOf({ step, date: day }) }) };
              const turned = turn && step !== "month" ? keyOfDay(before + turn * (step === "day" ? 1 : 7)) : undefined;
              const goal: Record<string, unknown> = { ...wanted, day: turned ?? (day ? wanted.day : now.day) };
              const right = Bun.deepEquals(now, goal) && now.day === keyOfDay(asked) && (!jumps || strays === 0);
              if (!right)
                wrong.push(
                  `${name}, ${after}: ${JSON.stringify({ ...now, asked: keyOfDay(asked), strays })} instead of ${JSON.stringify(goal)}`,
                );
            }
          }
        });
      await Promise.all([lane(), lane(), lane()]);
      expect(wrong).toEqual([]);
    },
    120_000,
  );
}

test.skipIf(browserName === "webkit")(
  "a new swipe or a turn of the wheel right after the jump counts at once",
  async () => {
    const wrong: string[] = [];
    const lane = (step: Step) =>
      opened(step, TOUCH, async (page) => {
        const swipe = await fingers(page);
        for (const pause of [0, 100, 300]) {
          await played(page, { place: START[step] });
          await swipe(onwards(step), 130);
          await page.evaluate((place) => window.calendarPage.setPlace(place), FAR[step]);
          await page.waitForTimeout(pause);
          await swipe(onwards(step), 130);
          const swiped = await played(page, {}, "rest");
          const next = { week: "2027-06-07", day: "2027-06-03", month: swiped.day }[step];
          if (swiped.off || swiped.day !== next || swiped.day <= firstOf(FAR[step]))
            wrong.push(`${step}, swiped after ${pause}: ${JSON.stringify(swiped)}`);

          await swipe(onwards(step), 130);
          await page.evaluate((place) => window.calendarPage.setPlace(place), FAR[step]);
          await page.waitForTimeout(pause);
          await page.mouse.move(500, 500);
          for (let turn = 0; turn < 4; turn++) await page.mouse.wheel(0, 40);
          const rolled = await played(page, {}, "rest");
          const right =
            step === "month"
              ? rolled.day > firstOf(FAR[step])
              : rolled.day === firstOf(FAR[step]) && rolled.minute === 600 + (160 / 80) * 60;
          if (rolled.off || !right) wrong.push(`${step}, rolled after ${pause}: ${JSON.stringify(rolled)}`);
        }
      });
    await Promise.all([lane("week"), lane("day"), lane("month")]);
    expect(wrong).toEqual([]);
  },
  60_000,
);

/** What a place that comes in the middle of a gesture has to show. */
const lookOf = (place: TimeCalendarPlace) => ({
  step: place.step,
  day: firstOf(place),
  off: 0,
  ...(place.hourHeight && { hour: place.hourHeight, minute: place.minute }),
});
const standing = ({ before: _, asked: __, strays: ___, ...now }: Played) => now;

for (const [name, step, way] of [
  ["a finger that is still down", "week", onwards("week")],
  ["a finger that is still down", "day", onwards("day")],
  ["a finger that is still down", "month", onwards("month")],
  ["two fingers that go on", "week", (share: number) => [400 - 60 * share, 440 + 60 * share].map((y, id) => ({ x: 400 + 60 * id, y }))],
  ["two fingers that go on", "day", (share: number) => [340 + 50 * share, 500 - 50 * share].map((y, id) => ({ x: 400 + 60 * id, y }))],
] as const) {
  test.skipIf(browserName === "webkit")(
    `${step}: ${name} after a jump change nothing until they come anew`,
    async () => {
      await opened(step, TOUCH, async (page) => {
        const touch = await fingers(page);
        const wrong: string[] = [];
        const compare = (what: string, now: object, wanted: object) =>
          Bun.deepEquals(now, wanted) || wrong.push(`${what}: ${JSON.stringify(now)} instead of ${JSON.stringify(wanted)}`);
        for (const wish of [START[step], NEAR[step], FAR[step], FAR[step === "month" ? "week" : "month"]]) {
          await played(page, { place: START[step] });
          await touch(way, 290, () => page.evaluate((place) => window.calendarPage.setPlace(place), wish));
          compare(`${wish.step} ${wish.date}`, standing(await played(page, {}, "rest")), lookOf(wish));
        }
        await played(page, { place: START[step] });
        await touch(way, 290, () => page.evaluate(() => document.querySelector<HTMLElement>(".k2-tcal-today")!.click()));
        const { day, off } = await played(page, {}, "rest");
        compare("Today", { day, off }, { day: firstOf(START[step]), off: 0 });
        // And anew they count.
        await touch(way, 290);
        const anew = standing(await played(page, {}, "rest"));
        const same = Bun.deepEquals({ day: anew.day, hour: anew.hour }, { day: firstOf(START[step]), hour: START[step].hourHeight });
        if (same || anew.off) wrong.push(`anew: ${JSON.stringify(anew)}`);
        expect(wrong).toEqual([]);
      });
    },
    40_000,
  );
}

test("what is left of a pinch on the trackpad after a jump changes nothing until a new one begins", async () => {
  const wrong: string[] = [];
  /** 24 steps, one a frame, and the jump before one of them. */
  const pinch = (page: Page, by: number, before: number, act: Act) =>
    page.evaluate(
      async ({ by, before, act }) => {
        for (let step = 0; step < 24; step++) {
          if (step === before && act.place) window.calendarPage.setPlace(act.place);
          if (step === before && act.click) document.querySelector<HTMLElement>(act.click)!.click();
          const event = { ctrlKey: true, deltaY: by, clientX: 500, clientY: 400, bubbles: true, cancelable: true };
          document.elementFromPoint(500, 400)!.dispatchEvent(new WheelEvent("wheel", event));
          await new Promise(requestAnimationFrame);
        }
      },
      { by, before, act },
    );
  const lane = (step: Step) =>
    opened(step, { width: 1024, height: 768 }, async (page) => {
      const compare = (what: string, now: object, wanted: object) =>
        Bun.deepEquals(now, wanted) || wrong.push(`${step}, ${what}: ${JSON.stringify(now)} instead of ${JSON.stringify(wanted)}`);
      for (const wish of [START[step], FAR[step], FAR[step === "month" ? "week" : "month"]]) {
        for (const before of [1, 6, 23]) {
          await played(page, { place: START[step] });
          await pinch(page, -3, before, { place: wish });
          compare(`${wish.step} ${wish.date} before step ${before}`, standing(await played(page, {}, "rest")), lookOf(wish));
        }
      }
      // A jump of the person keeps the height that the hours had reached, and no more.
      if (step !== "month") {
        const today = { act: { click: ".k2-tcal-today" } };
        await played(page, { place: START[step] });
        await pinch(page, -3, 6, today.act);
        const { day, off, hour } = await played(page, {}, "rest");
        compare("Today", { day, off, stays: hour! > 60 && hour! < 85 }, { day: firstOf(START[step]), off: 0, stays: true });
      }
      await played(page, { place: START[step] });
      await pinch(page, -3, -1, {});
      const anew = standing(await played(page, {}, "rest"));
      if (Bun.deepEquals(anew, lookOf(START[step]))) wrong.push(`${step}: a new one did nothing`);
    });
  await Promise.all([lane("week"), lane("day"), lane("month")]);
  expect(wrong).toEqual([]);
}, 60_000);

test("a key in the middle of a pull ends it, and the pointer that still holds it changes nothing", async () => {
  const wrong: string[] = [];
  const PULLS: Record<string, (page: Page) => Promise<unknown>> = {
    "the times": async (page) => {
      await page.mouse.move(30, 460);
      await page.mouse.down();
      await page.mouse.move(30, 500, { steps: 4 });
    },
    "the slider": async (page) => {
      await page.locator('.k2-tcal-step[data-step="week"]').hover();
      await page.mouse.down();
      // The slider holds the pointer from now on, so no other element hears of it.
      await page.locator('.k2-tcal-step[data-step="day"]').hover({ force: true });
      await page.locator('.k2-tcal-step[data-step="week"]').hover({ force: true });
    },
  };
  const lane = ([name, pull]: [string, (typeof PULLS)[string]]) =>
    opened("week", { width: 1024, height: 768 }, async (page) => {
      for (const [key, day] of [
        ["j", "2027-03-15"],
        ["k", "2027-03-01"],
        ["h", "2027-03-08"],
      ] as const) {
        await played(page, { place: START.week });
        await pull(page);
        const jumped = standing(await played(page, { key }));
        if (jumped.day !== day || jumped.off) wrong.push(`${name}, ${key}: ${JSON.stringify(jumped)}`);
        await page.mouse.move(400, 300, { steps: 4 });
        await page.mouse.up();
        const after = standing(await played(page, {}, "rest"));
        if (!Bun.deepEquals(after, jumped))
          wrong.push(`${name}, ${key}, moved on: ${JSON.stringify(after)} instead of ${JSON.stringify(jumped)}`);
      }
    });
  await Promise.all(Object.entries(PULLS).map(lane));
  expect(wrong).toEqual([]);
}, 40_000);

test("a jump ends the rolling at the edge while an event is held there, until it was away from the edge", async () => {
  const wrong: string[] = [];
  const size = { width: 1024, height: 768 };
  const lane = ([name, step, edge]: readonly [string, Step, { x?: number; y?: number }]) =>
    opened(
      step,
      size,
      async (page) => {
        const compare = (what: string, now: object, wanted: object) =>
          Bun.deepEquals(now, wanted) || wrong.push(`${name}, ${what}: ${JSON.stringify(now)} instead of ${JSON.stringify(wanted)}`);
        const middle = { x: 500, y: 400 };
        for (const wish of [START[step], NEAR[step], FAR[step]]) {
          await played(page, { place: START[step] });
          const begun = standing(await played(page, {}, "rest"));
          const from = step === "month" ? await inside(page, "costs") : await atTime(page, "2027-03-10", 10.2);
          await pull(page, from, middle);
          await page.mouse.move(edge.x ?? middle.x, edge.y ?? middle.y, { steps: 4 });
          await page.waitForFunction((begun) => JSON.stringify(Reflect.get(window, "look")()) !== begun, JSON.stringify(begun));
          await page.evaluate((place) => window.calendarPage.setPlace(place), wish);
          // the hand trembles, and longer than the slowest edge waits
          await page.mouse.move((edge.x ?? middle.x) - 3, (edge.y ?? middle.y) - 3);
          await page.waitForTimeout(1500);
          compare(`${wish.step} ${wish.date}`, standing(await played(page, {}, "rest")), lookOf(wish));
          // Away and back again it counts.
          await page.mouse.move(middle.x, middle.y, { steps: 3 });
          await page.waitForTimeout(50);
          await page.mouse.move(edge.x ?? middle.x, edge.y ?? middle.y, { steps: 3 });
          await page.waitForTimeout(1500);
          // settled: only whether it moved counts, not where it is by now
          if (Bun.deepEquals(await page.evaluate(look), lookOf(wish))) wrong.push(`${name}, ${wish.date}: it never rolled on again`);
          await page.keyboard.press("Escape");
          await page.mouse.up();
          compare("Escape", [await changes(page), await soon(() => leftovers(page), [])], [[], []]);
        }
      },
      "wait",
    );
  await Promise.all(
    (
      [
        ["lower edge of the hours", "week", { y: 762 }],
        ["next week", "week", { x: 1018 }],
        ["next day", "day", { x: 1018 }],
        ["lower edge of the weeks", "month", { y: 762 }],
      ] as const
    ).map(lane),
  );
  expect(wrong).toEqual([]);
}, 60_000);
