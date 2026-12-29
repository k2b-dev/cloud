import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages, fingers } from "../../../test/time-calendar-page";
import { keyOfDay } from "./days";
import type { TimeCalendarStep } from "./types";

/**
 * A jump in the middle of a gesture, or while the browser still rolls or snaps after one, in the year, the list and on a
 * phone. What was asked for stands until a new gesture begins. The fingers are real ones, which only Chromium lets a test
 * send.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

/** Runs in the page: what stands at the upper edge, and how far it is from there. */
const look = () => {
  const scroller = document.querySelector<HTMLElement>(".k2-tcal-year, .k2-tcal-band, .k2-tcal-list")!;
  const { top } = scroller.getBoundingClientRect();
  const first = [...scroller.querySelectorAll<HTMLElement>("[data-year], [data-week], [data-list-day]")]
    .map((part) => ({ part, box: part.getBoundingClientRect() }))
    .filter(({ box }) => box.bottom > top + 1)
    .sort((a, b) => a.box.top - b.box.top)[0]!;
  const { year, week, listDay } = first.part.dataset;
  // `+ 0`: a hair before its place rounds to -0, which is not equal to 0.
  return {
    step: document.querySelector<HTMLElement>(".k2-tcal")!.dataset.step!,
    first: year ?? week ?? listDay,
    off: Math.round(first.box.top - top) + 0,
  };
};
type Look = ReturnType<typeof look>;

type Act = { click?: string; key?: string; place?: { step: TimeCalendarStep; date: string } };
type Played = Look & { before: number; asked: number; strays: number };
/**
 * Runs in the page: waits, jumps and looks until nothing has moved for a while. `before` and `asked`: the first day the
 * calendar named right before the jump and with it. `strays`: the frames in which it stood anywhere else than in the end.
 */
const play = async ({ act, after }: { act: Act; after: number | "rest" }): Promise<Played> => {
  const look: () => Look = Reflect.get(window, "look");
  const scroller = () => document.querySelector<HTMLElement>(".k2-tcal-year, .k2-tcal-band, .k2-tcal-list")!;
  const at = () => `${scroller().className} ${scroller().scrollTop}`;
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
    const event = new KeyboardEvent("keydown", { key: act.key, bubbles: true, cancelable: true });
    document.querySelector<HTMLElement>(".k2-tcal-area :is([data-day], [data-open-day])")!.dispatchEvent(event);
  }
  const asked = window.calendarPage.calendar!.from();
  const seen = await rested();
  return { ...look(), before, asked, strays: seen.filter((one) => one !== seen.at(-1)).length };
};
const standing = ({ before: _, asked: __, strays: ___, ...now }: Played): Look => now;
const played = (page: Page, act: Act, after: number | "rest" = 0) =>
  page.evaluate(({ act, after }): Promise<Played> => Reflect.get(window, "play")({ act, after }), { act, after });

type View = { step: TimeCalendarStep; size: { width: number; height: number }; near?: string; far?: string };
const TODAY = "2027-03-10";
const PHONE = { width: 390, height: 780 };
const VIEWS: Record<string, View> = {
  year: { step: "year", size: { width: 1024, height: 900 }, near: "2028-02-10", far: "2041-02-10" },
  "year on a phone": { step: "year", size: PHONE, near: "2028-02-10", far: "2041-02-10" },
  "month on a phone": { step: "month", size: PHONE, near: "2027-04-14", far: "2027-09-15" },
  "week on a phone": { step: "week", size: PHONE, near: "2027-03-24", far: "2027-09-15" },
  list: { step: "list", size: PHONE },
};
const opened = ({ step, size }: View, run: (page: Page) => Promise<void>, touch = true) =>
  pages.open({ views: "real", events: shopEvents(), step, date: TODAY }, { ...size, touch }, async (page) => {
    await page.evaluate(`window.look = ${look}; window.play = ${play}`);
    await run(page);
  });
/** Back to today, after another place, because the one it was given last is none to go to. */
const reset = async (page: Page, step: TimeCalendarStep) => {
  await page.evaluate(() => window.calendarPage.setPlace({ step: "day", date: "2026-01-01" }));
  return standing(await played(page, { place: { step, date: TODAY } }));
};
/** Upwards, to what comes later. On a phone the small month is less than half as high as the calendar. */
const upwards = ({ step, size }: View) => {
  const [from, way] = step === "month" ? [330, 180] : step === "week" ? [150, 60] : [600, 300];
  return (share: number) => [{ x: size.width / 2, y: from - way * share }];
};

/** In ms after the finger let go. The band of a phone is the one of `hours-jumps.browser.test.ts`, so it gets fewer. */
const delaysOf = (step: TimeCalendarStep) => (step === "month" || step === "week" ? [0, 130] : [0, 40, 130, 300, 500]);
const JUMPS: Record<string, Act> = {
  Today: { click: ".k2-tcal-today" },
  h: { key: "h" },
  "the arrow on": { click: ".k2-tcal-arrow:last-child" },
  "the arrow back": { click: ".k2-tcal-arrow" },
  j: { key: "j" },
};

for (const [name, view] of Object.entries(VIEWS)) {
  test.skipIf(browserName === "webkit")(
    `${name}: a jump after a swipe of a finger shows what was asked for, however early it comes`,
    async () => {
      const { step, near, far } = view;
      const wrong: string[] = [];
      const cases: [string, Act][] = Object.entries(JUMPS).filter(([jump]) => step !== "list" || jump === "Today" || jump === "h");
      for (const date of [near, far]) if (date) cases.push([`the place ${date}`, { place: { step, date } }]);
      const lane = () =>
        opened(view, async (page) => {
          const swipe = await fingers(page);
          for (let next = cases.shift(); next; next = cases.shift()) {
            const [jump, act] = next;
            let off: number | undefined;
            for (const after of ["rest", ...delaysOf(step)] as const) {
              const start = await reset(page, step);
              await swipe(upwards(view), 130);
              const now = await played(page, act, after);
              // Without a pause between them it stands as it does after a long one.
              off ??= now.off;
              const asked = keyOfDay(now.asked);
              const first = step === "year" ? asked.slice(0, 4) : step === "list" ? start.first : asked;
              const isRight = now.step === step && now.first === first && now.off === off && (!act.place || now.strays === 0);
              if (!isRight) wrong.push(`${jump}, ${after}: ${JSON.stringify({ ...now, asked })} instead of ${first} ${off}`);
            }
          }
        });
      await Promise.all([lane(), lane(), lane()]);
      expect(wrong).toEqual([]);
    },
    120_000,
  );

  test.skipIf(browserName === "webkit")(
    `${name}: a finger that is still down after a jump changes nothing until it comes anew`,
    async () => {
      await opened(view, async (page) => {
        const { step, near } = view;
        const wrong: string[] = [];
        const swipe = await fingers(page);
        const acts: Act[] = [JUMPS.Today!, ...(near ? [{ place: { step, date: near } }] : [])];
        for (const act of acts) {
          await reset(page, step);
          const wanted = standing(await played(page, act));
          await reset(page, step);
          await swipe(upwards(view), 290, () =>
            page.evaluate(({ click, place }) => {
              if (click) document.querySelector<HTMLElement>(click)!.click();
              if (place) window.calendarPage.setPlace(place);
            }, act),
          );
          const now = standing(await played(page, {}, "rest"));
          if (!Bun.deepEquals(now, wanted))
            wrong.push(`${JSON.stringify(act)}: ${JSON.stringify(now)} instead of ${JSON.stringify(wanted)}`);
          // And anew it counts.
          await swipe(upwards(view), 290);
          if (Bun.deepEquals(standing(await played(page, {}, "rest")), wanted))
            wrong.push(`${JSON.stringify(act)}: a new swipe did nothing`);
        }
        expect(wrong).toEqual([]);
      });
    },
    40_000,
  );
}

test.skipIf(browserName === "webkit")(
  "a new swipe or a turn of the wheel right after the jump counts at once",
  async () => {
    const wrong: string[] = [];
    const lane = ([name, view]: [string, View]) =>
      opened(view, async (page) => {
        const swipe = await fingers(page);
        const today = async (pause: number) => {
          const start = await reset(page, view.step);
          await swipe(upwards(view), 130);
          await page.evaluate(() => document.querySelector<HTMLElement>(".k2-tcal-today")!.click());
          await page.waitForTimeout(pause);
          return start;
        };
        const later = (now: Look, start: Look) => now.first! > start.first! || (now.first === start.first && now.off < start.off);
        for (const pause of [0, 100, 300]) {
          const start = await today(pause);
          await swipe(upwards(view), 130);
          const swiped = await played(page, {}, "rest");
          if (!later(swiped, start)) wrong.push(`${name}, swiped after ${pause}: ${JSON.stringify(swiped)}`);
          await today(pause);
          await page.mouse.move(view.size.width / 2, 140);
          for (let turn = 0; turn < 4; turn++) await page.mouse.wheel(0, 40);
          const rolled = await played(page, {}, "rest");
          if (!later(rolled, start)) wrong.push(`${name}, rolled after ${pause}: ${JSON.stringify(rolled)}`);
        }
      });
    await Promise.all(Object.entries(VIEWS).map(lane));
    expect(wrong).toEqual([]);
  },
  60_000,
);

test("a jump right after a turn of the wheel shows what was asked for", async () => {
  const wrong: string[] = [];
  // Without touch, because WebKit has no wheel then.
  const lane = ([name, view]: [string, View]) =>
    opened(
      view,
      async (page) => {
        for (const act of [JUMPS.Today!, ...(view.near ? [{ place: { step: view.step, date: view.near } }] : [])]) {
          await reset(page, view.step);
          const wanted = standing(await played(page, act));
          for (const after of [0, 60, 200]) {
            await reset(page, view.step);
            await page.mouse.move(view.size.width / 2, 140);
            await page.mouse.wheel(0, 240);
            const now = standing(await played(page, act, after));
            if (!Bun.deepEquals(now, wanted))
              wrong.push(`${name}, ${JSON.stringify(act)}, ${after}: ${JSON.stringify(now)} instead of ${JSON.stringify(wanted)}`);
          }
        }
      },
      false,
    );
  await Promise.all(Object.entries(VIEWS).map(lane));
  expect(wrong).toEqual([]);
}, 60_000);
