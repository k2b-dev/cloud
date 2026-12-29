import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages, fingers, swingUnevenly } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import type { TimeCalendarPlace, TimeCalendarStep } from "./types";

/**
 * What still moves, or still lies on the picture, ends with what comes next: a scroll of the browser and a small window with
 * a place of the application, and a small window with a key that rolls. With a real wheel, real keys and, in Chromium, a real finger.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const PHONE = { width: 390, height: 780 };

/** Runs in the page: waits until nothing has moved for a while and says what stands there. */
const look = async () => {
  const find = (selector: string) => document.querySelector<HTMLElement>(selector);
  const scroller = () => find(".k2-tcal-band, .k2-tcal-hours-scroll, .k2-tcal-year, .k2-tcal-list")!;
  const at = () => `${scroller().className} ${scroller().scrollLeft} ${scroller().scrollTop} ${scroller().scrollHeight}`;
  const begin = performance.now();
  for (let [since, last] = [begin, at()]; performance.now() - since < 750 || "held" in scroller().dataset; ) {
    if (performance.now() - begin > 8000) throw new Error(`never rested: ${at()} ${JSON.stringify(scroller().dataset)}`);
    await new Promise(requestAnimationFrame);
    if (at() !== last) [last, since] = [at(), performance.now()];
  }
  const { top } = scroller().getBoundingClientRect();
  const net = find(".k2-tcal-net")?.getBoundingClientRect().height;
  const first = [...document.querySelectorAll<HTMLElement>(".k2-tcal-hour-page[data-front], .k2-tcal-week")]
    .map((part) => ({ part, box: part.getBoundingClientRect() }))
    .filter(({ box }) => net || box.bottom > top + 1)
    .sort((a, b) => a.box.top - b.box.top)[0];
  return {
    step: find(".k2-tcal")!.dataset.step!,
    title: find(".k2-tcal-heading h2")!.innerText,
    day: first?.part.querySelector<HTMLElement>("[data-day]")!.dataset.day,
    off: first && Math.round(first.box.top - top) + (net ? scroller().scrollTop : 0),
    ...(net && { hour: Math.round(net / 24) }),
  };
};
const go = (page: Page, place: TimeCalendarPlace) => page.evaluate((place) => window.calendarPage.setPlace(place), place);

/** The application goes there this long after the last step of the wheel, or after the finger let go. */
const DELAYS = [0, 60, 150];
const MOVES: Record<string, (page: Page) => Promise<unknown>> = {
  "a turn of the wheel": async (page) => {
    await page.mouse.move(600, 500);
    await page.mouse.wheel(0, 180);
  },
  "a long roll": async (page) => {
    await page.mouse.move(600, 500);
    for (let step = 0; step < 10; step++) {
      await page.mouse.wheel(0, 60);
      await page.waitForTimeout(8);
    }
  },
  ...(browserName === "chromium" && {
    "a fling": async (page) => (await fingers(page))((share) => [{ x: 500, y: 650 - 420 * share }], 100),
    "a short fling": async (page) => (await fingers(page))((share) => [{ x: 500, y: 500 - 90 * share }], 60),
  }),
};
const STARTS: TimeCalendarPlace[] = [
  { step: "2weeks", date: "2027-03-17" },
  { step: "month", date: "2027-03-17" },
  { step: "week", date: "2027-03-17", hourHeight: 60, minute: 480 },
  { step: "day", date: "2027-03-17", hourHeight: 60, minute: 480 },
];
for (const start of STARTS) {
  const hours = { hourHeight: 60, minute: 600 };
  const isWeeks = start.step === "2weeks" || start.step === "month";
  const wishes: TimeCalendarPlace[] = [
    start,
    { ...start, date: "2027-08-18", ...(!isWeeks && hours) },
    { step: start.step === "month" ? "2weeks" : "month", date: "2027-08-18" },
    { step: start.step === "week" ? "day" : "week", date: "2027-08-18", ...hours },
  ];
  test(`${start.step}: a place of the application ends what the browser still scrolls, and nothing is told`, async () => {
    const wrong: string[] = [];
    const run = async (wish: TimeCalendarPlace) => {
      await pages.open(
        { views: "real", events: shopEvents(), step: start.step, date: start.date },
        { ...WIDE, touch: browserName === "chromium" },
        async (page) => {
          await go(page, wish);
          const right = await page.evaluate(look);
          for (const [name, move] of Object.entries(MOVES)) {
            for (const after of DELAYS) {
              await go(page, start);
              await page.evaluate(look);
              await move(page);
              await page.waitForTimeout(after);
              await page.evaluate((place) => {
                window.calendarPage.places.splice(0);
                window.calendarPage.setPlace(place);
              }, wish);
              const now = await page.evaluate(look);
              const told = await page.evaluate(() => window.calendarPage.places);
              if (!Bun.deepEquals(now, right) || told.length > 0)
                wrong.push(
                  `${name}, ${after} ms, ${wish.step} ${wish.date}: ${JSON.stringify([now, told])} instead of ${JSON.stringify(right)}`,
                );
            }
          }
        },
      );
    };
    await Promise.all(wishes.map(run));
    expect(wrong).toEqual([]);
  }, 120_000);
}

const DAY = "2027-03-10";
type View = { step: TimeCalendarStep; size: typeof WIDE };
const VIEWS: Record<string, View> = {
  month: { step: "month", size: WIDE },
  "2 weeks": { step: "2weeks", size: WIDE },
  week: { step: "week", size: WIDE },
  day: { step: "day", size: WIDE },
  list: { step: "list", size: WIDE },
  "month on a phone": { step: "month", size: PHONE },
  "list on a phone": { step: "list", size: PHONE },
};
type Thing = "card" | "list" | "menu";
/** Everything that opens on the day of the scene. */
const scene = (step: TimeCalendarStep): CalendarScene => ({
  views: "real",
  events: shopEvents(),
  step,
  date: DAY,
  opens: true,
  menus: true,
  omitted: { [DAY]: 3 },
});
/** Opens it where it shows, waits, and sends the application to another place. */
const openAndGo = async ({ thing, after, place }: { thing: Thing; after: number; place: TimeCalendarPlace }) => {
  const isOpen = () => document.querySelector(".k2-tcal-window, [role='menu']") !== null;
  const find = (selector: string) =>
    [...document.querySelectorAll<HTMLElement>(`.k2-tcal-area ${selector}`)].find((one) => one.checkVisibility() && one.clientHeight > 0)!;
  if (thing === "card") find('[data-entry="costs"]').click();
  else if (thing === "list") find('[data-more="2027-03-10"]').click();
  else {
    const target = find('[data-entry="costs"]');
    const { left, top } = target.getBoundingClientRect();
    const event = { clientX: left + 2, clientY: top + 2, button: 2, pointerType: "mouse", bubbles: true, cancelable: true };
    target.dispatchEvent(new PointerEvent("contextmenu", event));
  }
  const opened = isOpen();
  await new Promise((done) => setTimeout(done, after));
  window.calendarPage.setPlace(place);
  for (let frames = 0; frames < 3; frames++) await new Promise(requestAnimationFrame);
  return `${opened ? "opened" : "never opened"}, ${isOpen() ? "still open" : "closed"}`;
};
for (const [name, { step, size }] of Object.entries(VIEWS)) {
  test(`${name}: a card, the list of a day and a menu close when the application goes to another place`, async () => {
    const other: TimeCalendarStep = step === "month" ? "week" : "month";
    const lane = async (thing: Thing) => {
      const seen: string[] = [];
      for (const goal of [step, other]) {
        for (const after of [0, 60]) {
          await pages.open(scene(step), size, async (page) => {
            const place = { step: goal, date: "2027-08-18" };
            seen.push(`${thing}, ${goal} after ${after}: ${await page.evaluate(openAndGo, { thing, after, place })}`);
          });
        }
      }
      return seen;
    };
    const seen = (await Promise.all([lane("card"), lane("list"), lane("menu")])).flat();
    expect(seen).toHaveLength(12);
    expect(seen.filter((one) => !one.endsWith(": opened, closed"))).toEqual([]);
  }, 30_000);
}

/** Runs in the page: the focus goes from the small window to the day, the hour or the event where the Tab key stops. */
const toPicture = () => {
  const all = document.querySelectorAll<HTMLElement>(".k2-tcal-area :is([tabindex='0'], .k2-tcal-list [data-open-day])");
  const focus = [...all].find((one) => one.checkVisibility())!;
  focus.focus({ preventScroll: true });
  return document.activeElement === focus && document.querySelector(".k2-tcal-window") !== null;
};
/** Presses a key and says whether the browser rolled the picture with it, also when that came back, and whether the small window closed. */
const pressed = async (page: Page, key: string): Promise<string> => {
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".k2-tcal-band, .k2-tcal-hours-scroll, .k2-tcal-list")!;
    Reflect.set(window, "rolls", 0);
    scroller.addEventListener("scroll", () => Reflect.set(window, "rolls", Reflect.get(window, "rolls") + 1));
  });
  await page.keyboard.press(key);
  await page.waitForTimeout(400);
  return page.evaluate(() => {
    const isOpen = document.querySelector(".k2-tcal-window") !== null;
    return `${Reflect.get(window, "rolls") ? "rolls" : "stands"}, ${isOpen ? "open" : "closed"}`;
  });
};
const NO_ROOM: CalendarScene = { views: "real", opens: true, date: DAY, events: shopEvents().filter(({ id }) => id === "costs") };
for (const [name, step, from, to, up] of [
  ["the month", "month", WIDE, undefined, "rolls, closed"],
  ["two weeks", "2weeks", WIDE, undefined, "rolls, closed"],
  ["the month of a phone", "month", PHONE, undefined, "rolls, closed"],
  ["the week of a phone", "week", PHONE, undefined, "rolls, closed"],
  ["a week that just became the single row of a phone", "week", WIDE, PHONE, "rolls, closed"],
  ["a day that just became the single row of a phone", "day", WIDE, PHONE, "rolls, closed"],
  ["the week", "week", WIDE, undefined, "rolls, closed"],
  // It begins at its first day.
  ["the list", "list", WIDE, undefined, "stands, open"],
] as const) {
  test(`Page Down and Page Up with the focus in the calendar close a small window when they roll the picture: ${name}`, async () => {
    const lane = async (thing: string) => {
      const seen: string[] = [];
      for (const key of ["PageDown", "PageUp"]) {
        await pages.open(scene(step), from, async (page) => {
          await page.locator(`.k2-tcal-area ${thing}`).first().click();
          await page.locator(".k2-tcal-window").waitFor();
          if (to) {
            await page.setViewportSize(to);
            await page.waitForFunction((width) => window.calendarPage.calendar!.size().width === width, to.width);
          }
          const focused = await page.evaluate(toPicture);
          let after = await pressed(page, key);
          // A WebKit that has just started sometimes rolls nothing with its first keys.
          const rolls = key === "PageDown" || up.startsWith("rolls");
          for (let more = 0; rolls && more < 5 && after === "stands, open"; more++) after = await pressed(page, key);
          seen.push(`${key}: ${focused ? "" : "not in the calendar, "}${after}`);
        });
      }
      return seen;
    };
    const right = ["PageDown: rolls, closed", `PageUp: ${up}`];
    expect(await Promise.all(['[data-entry="costs"]', `[data-more="${DAY}"]`].map(lane))).toEqual([right, right]);
  }, 30_000);
}

for (const [name, given, size, keys] of [
  ["the month", scene("month"), WIDE, []],
  ["the week", scene("week"), WIDE, []],
  ["the month of a phone", scene("month"), PHONE, []],
  ["a list that fits", { ...NO_ROOM, step: "list" }, WIDE, ["PageDown", "End", "ArrowDown"]],
  ["a day that fits", { ...NO_ROOM, step: "day" }, { width: 1126, height: 3000 }, ["PageDown", "End", "ArrowDown"]],
] as const) {
  test(`a key closes the card when the picture rolls with it, and leaves it open when nothing does: ${name}`, async () => {
    // Which of them roll differs from browser to browser: WebKit does it with an arrow, whatever is held with it.
    const held = ["Shift+PageDown", "Shift+ArrowDown", "Control+ArrowDown", "Control+PageDown", "Alt+PageDown", "Meta+ArrowDown"];
    const waiting: string[] = [...keys, ...held];
    const seen: string[] = [];
    while (waiting.length > 0) {
      await pages.open(given, size, async (page) => {
        await page.locator('.k2-tcal-area [data-entry="costs"]').first().click();
        await page.locator(".k2-tcal-window").waitFor();
        expect(await page.evaluate(toPicture)).toBe(true);
        for (let key = waiting.shift(); key; key = seen.at(-1)!.endsWith("open") ? waiting.shift() : undefined) {
          seen.push(`${key}: ${await pressed(page, key)}`);
        }
      });
    }
    expect(seen).toHaveLength(keys.length + held.length);
    expect(seen.filter((one) => !/: (stands, open|rolls, closed)$/.test(one))).toEqual([]);
    if (keys.length > 0 || browserName === "chromium") expect(seen.filter((one) => one.includes("rolls"))).toEqual([]);
  }, 30_000);
}

test("after a key that rolls nothing the calendar soon stops waiting for the picture, also on a busy page", async () => {
  const lane = async ([task, after]: readonly [number, number]) => {
    let state = "";
    await pages.open({ ...scene("month"), manual: true }, WIDE, async (page) => {
      await page.locator('.k2-tcal-area [data-entry="costs"]').first().click();
      await page.locator(".k2-tcal-window").waitFor();
      expect(await page.evaluate(toPicture)).toBe(true);
      state = await page.evaluate(
        async ({ task, after }) => {
          const { clock } = window.calendarPage;
          const band = document.querySelector<HTMLElement>(".k2-tcal-band")!;
          // The browser rolls nothing with a key from a script.
          document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", shiftKey: true, bubbles: true }));
          for (const end = clock!.now() + after; clock!.now() < end; clock!.run(4)) clock!.hang(task);
          const scrolled = new Promise((done) => band.addEventListener("scroll", done, { once: true }));
          band.scrollTop += Number.parseFloat(band.style.gridAutoRows);
          await scrolled;
          await new Promise(requestAnimationFrame);
          return document.querySelector(".k2-tcal-window") ? "open" : "closed";
        },
        { task, after },
      );
    });
    return `tasks of ${task} ms, after ${after} ms: ${state}`;
  };
  const cases = [
    [0, 100],
    [0, 400],
    [45, 100],
    [45, 400],
  ] as const;
  expect(await Promise.all(cases.map(lane))).toEqual([
    "tasks of 0 ms, after 100 ms: closed",
    "tasks of 0 ms, after 400 ms: open",
    "tasks of 45 ms, after 100 ms: closed",
    "tasks of 45 ms, after 400 ms: open",
  ]);
}, 30_000);

const PAUSES = [100, 120, 140] as const;
const NEXT = { week: ["2027-03-15", "2027-03-22", "2027-03-29"], day: ["2027-03-11", "2027-03-12", "2027-03-13"] } as const;
for (const step of ["week", "day"] as const) {
  test(`${step}: a swipe on the trackpad that pauses at its beginning turns one page`, async () => {
    await pages.open({ views: "real", events: shopEvents(), step, date: DAY }, WIDE, async (page) => {
      for (const [at, pause] of PAUSES.entries()) {
        const ways = [6, 9, 12, ...new Array(24).fill(22)];
        const turns = await swingUnevenly(page, ".k2-tcal-hours-scroll", ways, [8, 8, pause, ...new Array(24).fill(8)]);
        // settled: `look` waits until nothing has moved for a while
        const { day } = await page.evaluate(look);
        expect({ pause, turns, day }).toEqual({ pause, turns: 1, day: NEXT[step][at]! });
      }
    });
  }, 30_000);

  test.skipIf(browserName === "webkit")(
    `${step}: a swipe of a finger that pauses at its beginning turns one page`,
    async () => {
      await pages.open(
        { views: "real", events: shopEvents(), step, date: DAY },
        { width: 1024, height: 768, touch: true },
        async (page) => {
          const swipe = await fingers(page);
          for (const [at, pause] of PAUSES.entries()) {
            // The first half of the steps goes 24 px, and the finger rests there.
            const way = (share: number) => [{ x: 760 - (share <= 0.5 ? 48 * share : 24 + 900 * (share - 0.5)), y: 500 }];
            await swipe(way, 240, () => page.waitForTimeout(pause));
            const { day } = await page.evaluate(look);
            expect({ pause, day }).toEqual({ pause, day: NEXT[step][at]! });
          }
        },
      );
    },
    30_000,
  );
}

test("weeks: a jump right after a zoom stands there at once, and every other jump glides", async () => {
  const seen: string[] = [];
  const lane = async (step: "2weeks" | "month") => {
    for (const jump of ["today", "next", "previous"] as const) {
      for (const zooms of [true, false]) {
        await pages.open({ views: "real", events: shopEvents(), step, date: "2027-04-14" }, WIDE, async (page) => {
          await page.evaluate(look);
          const now = await page.evaluate(
            ({ jump, zooms, deltaY }) => {
              const band = document.querySelector<HTMLElement>(".k2-tcal-band")!;
              const arrows = document.querySelectorAll<HTMLElement>(".k2-tcal-arrow");
              const { left, top } = band.getBoundingClientRect();
              const event = { clientX: left + 400, clientY: top + 60, deltaY, ctrlKey: true, bubbles: true, cancelable: true };
              if (zooms) band.querySelector(".k2-tcal-week")!.dispatchEvent(new WheelEvent("wheel", event));
              if (jump === "today") document.querySelector<HTMLElement>(".k2-tcal-today")!.click();
              else arrows[jump === "next" ? 1 : 0]!.click();
              return band.scrollTop;
            },
            { jump, zooms, deltaY: step === "month" ? -120 : 120 },
          );
          await page.evaluate(look);
          const end = await page.locator(".k2-tcal-band").evaluate((band) => band.scrollTop);
          const stands = Math.abs(end - now) < 1;
          if (stands !== zooms) seen.push(`${step}, ${jump} ${zooms ? "after a zoom" : "alone"}: ${now}, then ${end}`);
        });
      }
    }
  };
  await Promise.all([lane("2weeks"), lane("month")]);
  expect(seen).toEqual([]);
}, 60_000);
