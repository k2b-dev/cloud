import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages, fingers } from "../../../test/time-calendar-page";
import type { TimeCalendarPlace } from "./types";

/**
 * A jump while the page hangs. The browser scrolls and snaps on meanwhile, and the page hears of that only after the jump,
 * however long ago the finger let go. The page is held at the moments that matter, so the order is the same on every machine.
 * The fingers are real ones, which only Chromium lets a test send. The wheel turns in both browsers.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

type View = {
  size: { width: number; height: number };
  start: TimeCalendarPlace;
  /** Where the application goes. */
  wish: TimeCalendarPlace;
  way?: (share: number) => { x: number; y: number }[];
};
const WIDE = { width: 1024, height: 768 };
const PHONE = { width: 390, height: 780 };
const sideways = (share: number) => [{ x: 760 - 500 * share, y: 500 }];
const upwards = (share: number) => [{ x: 500, y: 600 - 300 * share }];
const VIEWS: Record<string, View> = {
  day: {
    size: WIDE,
    start: { step: "day", date: "2027-04-14", hourHeight: 60, minute: 480 },
    wish: { step: "day", date: "2027-03-12", hourHeight: 60, minute: 600 },
    way: sideways,
  },
  week: {
    size: WIDE,
    start: { step: "week", date: "2027-04-14", hourHeight: 60, minute: 480 },
    wish: { step: "week", date: "2027-03-24", hourHeight: 60, minute: 600 },
    way: sideways,
  },
  // From so far away it stands there at once. To a week close by it glides, and with that the browser ends the swipe itself.
  "2 weeks": { size: WIDE, start: { step: "2weeks", date: "2027-06-14" }, wish: { step: "2weeks", date: "2027-04-14" }, way: upwards },
  month: { size: WIDE, start: { step: "month", date: "2027-06-14" }, wish: { step: "month", date: "2027-04-14" }, way: upwards },
  year: {
    size: { width: 1024, height: 900 },
    start: { step: "year", date: "2031-02-10" },
    wish: { step: "year", date: "2028-02-10" },
    way: upwards,
  },
  "month on a phone": {
    size: PHONE,
    start: { step: "month", date: "2027-06-14" },
    wish: { step: "month", date: "2027-04-14" },
    way: (share) => [{ x: 195, y: 330 - 180 * share }],
  },
};

type Act = { click?: string; key?: string; place?: TimeCalendarPlace };
const JUMPS: Record<string, Act> = {
  Today: { click: ".k2-tcal-today" },
  "the arrow on": { click: ".k2-tcal-arrow:last-child" },
  "the arrow back": { click: ".k2-tcal-arrow" },
  "the key h": { key: "h" },
};

type Order = { wait: number; before: number; after: number; between?: number };
/**
 * In ms: the page lives on after the finger let go, hangs, jumps, and hangs again. `between`: from the jump on a listener of the
 * application works this long for each scroll, and only then the browser tells the end of it, still in the same frame.
 */
const LATE: Order = { wait: 100, before: 300, after: 0 };
const LONG: Order[] = [
  { wait: 0, before: 300, after: 300 },
  // Longer than any wait of the calendar.
  { wait: 40, before: 0, after: 2200 },
  { wait: 60, before: 0, after: 0, between: 130 },
  { wait: 150, before: 0, after: 0, between: 130 },
];

/** Runs in the page, before the gesture. `on`: what ends the gesture, and the page hangs and jumps after it. */
const arm = ({ act, on, wait, before, after, between = 0 }: Order & { act: Act; on: "touchend" | "wheel" }) => {
  const page = window.calendarPage;
  const find = (selector: string) => document.querySelector<HTMLElement>(selector);
  const scroller = () => find(".k2-tcal-hours-scroll, .k2-tcal-band, .k2-tcal-year")!;
  const hang = (ms: number) => {
    for (const end = performance.now() + ms; performance.now() < end; );
  };
  const rested = async () => {
    const at = () => `${scroller().scrollLeft} ${scroller().scrollTop} ${Object.keys(scroller().dataset)}`;
    const begin = performance.now();
    for (
      let [since, last] = [begin, ""];
      performance.now() - since < 320 || "free" in scroller().dataset || "held" in scroller().dataset;
    ) {
      if (performance.now() - begin > 9000) throw new Error(`never rested: ${at()}`);
      await new Promise(requestAnimationFrame);
      if (at() !== last) [last, since] = [at(), performance.now()];
    }
  };
  const look = () => {
    const box = scroller().getBoundingClientRect();
    const net = find(".k2-tcal-net")?.getBoundingClientRect().height;
    const [first] = [...document.querySelectorAll<HTMLElement>(".k2-tcal-hour-page[data-front], .k2-tcal-week, [data-year]")]
      .map((part) => ({ part, box: part.getBoundingClientRect() }))
      .filter((one) => net || one.box.bottom > box.top + 1)
      .sort((a, b) => a.box.top - b.box.top);
    return {
      title: find(".k2-tcal-heading h2")!.innerText,
      shows: first!.part.dataset.year ?? first!.part.querySelector<HTMLElement>("[data-day]")!.dataset.day,
      off: net
        ? Math.round(first!.box.left - find(".k2-tcal-times")!.getBoundingClientRect().right) + 0
        : Math.round(first!.box.top - box.top) + 0,
      ...(net && { minute: Math.round((scroller().scrollTop / net) * 1440) }),
      chosen: page.calendar!.day(),
      from: page.calendar!.from(),
    };
  };
  const jump = async () => {
    hang(before);
    page.places.length = 0;
    const ended = new AbortController();
    scroller().addEventListener("scroll", () => hang(between), { signal: ended.signal });
    if (act.click) find(act.click)!.click();
    if (act.place) page.setPlace(act.place);
    if (act.key) {
      const cell = find(".k2-tcal-area [tabindex='0']")!;
      cell.focus({ preventScroll: true });
      cell.dispatchEvent(new KeyboardEvent("keydown", { key: act.key, bubbles: true, cancelable: true }));
    }
    const [from, chosen] = [page.calendar!.from(), page.calendar!.day()];
    hang(after);
    await rested();
    ended.abort();
    const now = look();
    const told = page.places.map(([place]) => place);
    const focused = act.key && (document.activeElement as HTMLElement).closest<HTMLElement>("[data-day]")?.dataset.day;
    // The same place anew, without any gesture before it, shows what has to stand there.
    const day = (number: number) => new Date(number * 864e5).toISOString().slice(0, 10);
    const place = { ...page.known, step: page.calendar!.step(), date: day(chosen), from: day(from) };
    page.setPlace({
      ...place,
      ...("minute" in now && { hourHeight: page.calendar!.hourHeight(), minute: act.place?.minute ?? now.minute }),
    });
    await rested();
    return { now, wanted: { ...look(), from, chosen }, told, focused, named: day(chosen) };
  };
  const result = new Promise<Awaited<ReturnType<typeof jump>>>((done, fail) => {
    const run = () => jump().then(done, fail);
    setTimeout(() => fail(new Error(`no ${on} within 12 s`)), 12_000);
    // Within the step of the wheel, after the calendar heard of it: the browser scrolls only once the page has let go of it.
    if (on === "wheel") find(".k2-tcal-area")!.addEventListener("wheel", run, { once: true });
    else window.addEventListener("touchend", () => setTimeout(run, wait), { once: true });
  });
  // A failure is told where the test waits for it.
  result.catch(() => {});
  Reflect.set(window, "result", result);
};
type Result = {
  now: { chosen: number };
  wanted: { chosen: number };
  told: TimeCalendarPlace[];
  /** The focused day, if the focus is on one, and the day that the calendar named with the jump. */
  focused?: string;
  named: string;
};

/** Goes to the start, plays the gesture with the jump after it, and says what is wrong in the end. */
const played = async (page: Page, view: View, act: Act, order: Order, on: "touchend" | "wheel", gesture: () => Promise<unknown>) => {
  await page.evaluate((place) => window.calendarPage.setPlace(place), view.start);
  await page.waitForFunction(() => !document.querySelector("[data-held]"));
  await page.evaluate(arm, { act, on, ...order });
  await gesture();
  const { now, wanted, told, focused, named } = await page.evaluate((): Promise<Result> => Reflect.get(window, "result"));
  const faults: string[] = [];
  if (!Bun.deepEquals(now, wanted)) faults.push(`${JSON.stringify(now)} instead of ${JSON.stringify(wanted)}`);
  if (told.length > 1 || told.some(({ date }) => date !== named)) faults.push(`named ${named} and told ${JSON.stringify(told)}`);
  if (focused && focused !== named) faults.push(`named ${named} with the focus on ${focused}`);
  return faults;
};
const opened = (view: View, touch: boolean, run: (page: Page) => Promise<void>) =>
  pages.open({ views: "real", events: shopEvents(), step: view.start.step, date: view.start.date }, { ...view.size, touch }, run);
type Case = [string, Act, Order];
/** Every jump right after a hang, and Today in the other orders as well. */
const casesOf = (view: View): Case[] => [
  ...[...Object.entries(JUMPS), ["a place", { place: view.wish }] as const].map(([name, act]): Case => [name, act, LATE]),
  ...LONG.map((order): Case => ["Today", JUMPS.Today!, order]),
];

for (const [name, view] of Object.entries(VIEWS)) {
  test.skipIf(browserName === "webkit")(
    `${name}: a jump stands, however late the page hears of the swipe before it`,
    async () => {
      const wrong: string[] = [];
      const cases = casesOf(view);
      const lane = () =>
        opened(view, true, async (page) => {
          const swipe = await fingers(page);
          for (let next = cases.shift(); next; next = cases.shift()) {
            const [jump, act, order] = next;
            const faults = await played(page, view, act, order, "touchend", () => swipe(view.way!, 130));
            wrong.push(...faults.map((fault) => `${jump} ${JSON.stringify(order)}: ${fault}`));
          }
        });
      await Promise.all([lane(), lane(), lane()]);
      expect(wrong).toEqual([]);
    },
    60_000,
  );
}

test.skipIf(browserName === "webkit")(
  "a jump stands right after a swipe on a processor that is six times slower",
  async () => {
    const wrong: string[] = [];
    const views = Object.entries(VIEWS);
    const lane = async () => {
      for (let next = views.shift(); next; next = views.shift()) {
        const [name, view] = next;
        await opened(view, true, async (page) => {
          const swipe = await fingers(page);
          await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 6 });
          for (const wait of [60, 150]) {
            const faults = await played(page, view, JUMPS.Today!, { wait, before: 0, after: 0 }, "touchend", () => swipe(view.way!, 130));
            wrong.push(...faults.map((fault) => `${name}, after ${wait} ms: ${fault}`));
          }
        });
      }
    };
    await Promise.all([lane(), lane(), lane()]);
    expect(wrong).toEqual([]);
  },
  60_000,
);

test("a jump stands, however late the page hears of the turn of the wheel before it", async () => {
  const wrong: string[] = [];
  const lane = (name: string) => {
    const view = VIEWS[name]!;
    // Without touch, because WebKit has no wheel then.
    return opened(view, false, async (page) => {
      await page.mouse.move(view.size.width / 2, view.size.height / 4);
      for (const [jump, act] of [
        ["Today", JUMPS.Today!],
        ["a place", { place: view.wish }],
      ] as const) {
        for (const order of [
          { wait: 0, before: 300, after: 0 },
          { wait: 0, before: 0, after: 400 },
          { wait: 0, before: 0, after: 1200 },
          { wait: 0, before: 0, after: 0, between: 130 },
        ]) {
          const faults = await played(page, view, act, order, "wheel", () => page.mouse.wheel(0, 180));
          wrong.push(...faults.map((fault) => `${name}, ${jump} ${JSON.stringify(order)}: ${fault}`));
        }
      }
    });
  };
  await Promise.all(["week", "2 weeks", "month", "month on a phone"].map(lane));
  expect(wrong).toEqual([]);
}, 60_000);

test.skipIf(browserName === "webkit")(
  "a finger that comes anew after the jump takes over at once, also in a page that hangs then",
  async () => {
    const wrong: string[] = [];
    const lane = (name: string) => {
      const view = VIEWS[name]!;
      return opened(view, true, async (page) => {
        const swipe = await fingers(page);
        for (const ms of [0, 200]) {
          await page.evaluate((place) => window.calendarPage.setPlace(place), view.start);
          await page.waitForFunction(() => !document.querySelector("[data-held]"));
          await swipe(view.way!, 130);
          const from = await page.evaluate(
            ({ wish, ms }) => {
              window.calendarPage.setPlace(wish);
              const from = window.calendarPage.calendar!.from();
              let steps = 0;
              const hangs = () => {
                if (++steps !== 2) return;
                window.removeEventListener("touchmove", hangs, { capture: true });
                for (const end = performance.now() + ms; performance.now() < end; );
              };
              window.addEventListener("touchmove", hangs, { capture: true, passive: true });
              return from;
            },
            { wish: view.wish, ms },
          );
          await swipe(view.way!, 130);
          // Rested, and nothing is held any more.
          await page.waitForTimeout(900);
          const to = await page.evaluate(() => window.calendarPage.calendar!.from());
          const most = { day: 1, week: 7, year: 366 }[name] ?? 20 * 7;
          if (to <= from || to - from > most) wrong.push(`${name}, held for ${ms}: ${to - from} days on`);
        }
      });
    };
    await Promise.all(["day", "week", "month", "year"].map(lane));
    expect(wrong).toEqual([]);
  },
  60_000,
);

/** Every frame of the page takes this long, in ms. */
const SLOW = 200;
test("a page whose frames are all slow holds the calendar hardly longer than another one after a jump", async () => {
  const wrong: string[] = [];
  const lane = (name: string, on: "touchend" | "wheel") => {
    const view = VIEWS[name]!;
    return opened(view, on === "touchend", async (page) => {
      await page.evaluate((place) => window.calendarPage.setPlace(place), view.start);
      await page.waitForFunction(() => !document.querySelector("[data-held]"));
      await page.evaluate(
        ({ on, SLOW }) => {
          const held = new Promise<{ frames: number; more: number }>((done) => {
            let jumped = false;
            let waited = false;
            let [frames, more] = [0, 0];
            const frame = () => {
              const holds = document.querySelector("[data-held]") !== null;
              if (jumped && !holds) return done({ frames, more });
              if (holds) frames++;
              if (holds && waited) more++;
              for (const end = performance.now() + SLOW; performance.now() < end; );
              requestAnimationFrame(frame);
            };
            requestAnimationFrame(frame);
            const jump = () => {
              document.querySelector<HTMLElement>(".k2-tcal-today")!.click();
              jumped = true;
              // As long as the brake needs by the clock (`SNAPS` and `ROLLS` in `brake.ts`), from the frame in which it begins.
              const wait = () => {
                waited = true;
              };
              requestAnimationFrame(() => setTimeout(wait, on === "wheel" ? 300 : 2000));
            };
            document.querySelector(".k2-tcal-area")!.addEventListener(on, jump, { once: true });
          });
          Reflect.set(window, "result", held);
        },
        { on, SLOW },
      );
      if (on === "touchend") await (await fingers(page))(view.way!, 130);
      else {
        await page.mouse.move(view.size.width / 2, view.size.height / 4);
        await page.mouse.wheel(0, 180);
      }
      const { frames, more } = await page.evaluate((): Promise<{ frames: number; more: number }> => Reflect.get(window, "result"));
      // Compared with a wait of the page itself, because WebKit runs a timer up to a second late between slow frames.
      if (frames < 1 || more > 1) wrong.push(`${name}, ${on}: held for ${frames} frames, ${more} of them too many`);
    });
  };
  const lanes = [lane("month", "wheel"), lane("month on a phone", "wheel")];
  if (browserName !== "webkit") lanes.push(lane("day", "touchend"), lane("month", "touchend"), lane("year", "touchend"));
  await Promise.all(lanes);
  expect(wrong).toEqual([]);
}, 40_000);
