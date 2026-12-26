import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import { dayOfKey, keyOfDay } from "./days";
import type { TimeCalendarStep } from "./types";
import { wordsFor } from "./words";

/**
 * After every change of the place a focused day is the chosen one in the picture, whatever changed it, so that the next key
 * counts for what someone sees. The month on a large screen is in the table for comparison.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const scene = (rest: CalendarScene = {}): CalendarScene => ({ views: "real", events: shopEvents(), ...rest });
const headButton =
  (name: string, last = false) =>
  async (page: Page) => {
    const buttons = page.locator(name);
    // Pressed without taking the focus, as a page does with a button of its own.
    await (last ? buttons.last() : buttons.first()).evaluate((button: HTMLElement) => button.click());
  };
const key = (name: string) => (page: Page) => page.keyboard.press(name);
const WAYS = {
  h: key("h"),
  j: key("j"),
  k: key("k"),
  PageDown: key("PageDown"),
  Today: headButton(".k2-tcal-today"),
  next: headButton(".k2-tcal-arrow", true),
  previous: headButton(".k2-tcal-arrow"),
  page: (page: Page) =>
    page.evaluate(() => {
      const { calendarPage } = window;
      calendarPage.setPlace({ step: calendarPage.known.step, date: "2031-08-31" });
    }),
  swipe: async (page: Page) => {
    const phone = page.viewportSize()!.width < 560;
    const wheel = (await page.locator(".k2-tcal").getAttribute("data-step")) === "year" && !phone ? 120 : 700;
    await page.locator(".k2-tcal-year, .k2-tcal-band").hover();
    await page.mouse.wheel(0, wheel);
  },
};
type Way = keyof typeof WAYS;

/** Waits until nothing rolls any more. */
const rested = async (page: Page) => {
  await page.evaluate(async () => {
    const at = () =>
      [...document.querySelectorAll<HTMLElement>(".k2-tcal-year, .k2-tcal-band, .k2-tcal-list")]
        .map((one) => `${one.scrollTop} ${one.dataset.free}`)
        .join();
    for (let tries = 0, before = ""; tries < 20; tries++) {
      if (before === at()) return;
      before = at();
      await new Promise((done) => setTimeout(done, 300));
    }
    throw new Error(`it never rested: ${at()}`);
  });
  await settled(page);
};
/** The day with the focus, whether all of it shows, its name, and the days where the Tab key stops. */
const focus = (page: Page) =>
  page.evaluate(() => {
    const cell = document.activeElement as HTMLElement;
    const view = cell.closest(".k2-tcal-year, .k2-tcal-band")?.getBoundingClientRect();
    const box = cell.getBoundingClientRect();
    return {
      day: cell.dataset.day,
      shows: view !== undefined && box.top >= view.top - 1 && box.bottom <= view.bottom + 1,
      name: cell.ariaLabel,
      stops: [...document.querySelectorAll<HTMLElement>('.k2-tcal-area [data-day][tabindex="0"]')].map((one) => one.dataset.day),
    };
  });
const title = (page: Page) => page.locator(".k2-tcal-heading h2").innerText();

const words = wordsFor("de");
const month = { h: "2027-03-10", j: "2027-06-01", k: "2027-04-01", PageDown: "2027-06-30", page: "2031-08-31" };
const year = { h: "2027-03-10", j: "2029-02-28", k: "2027-02-28", PageDown: "2029-02-28", page: "2031-08-31" };
const VIEWS: { view: string; step: TimeCalendarStep; width: number; start: string; leads: Partial<Record<Way, string>> }[] = [
  { view: "year", step: "year", width: 1126, start: "2028-02-29", leads: { ...year, swipe: "2029-02-28" } },
  { view: "year on a phone", step: "year", width: 390, start: "2028-02-29", leads: year },
  { view: "month on a phone", step: "month", width: 390, start: "2027-05-31", leads: month },
  {
    view: "week on a phone",
    step: "week",
    width: 390,
    start: "2027-05-31",
    leads: { h: "2027-03-10", j: "2027-06-07", k: "2027-05-24", PageDown: "2027-06-30", page: "2031-08-31" },
  },
  { view: "month", step: "month", width: 1126, start: "2027-05-31", leads: month },
];

for (const { view, step, width, start, leads } of VIEWS) {
  test(`${view}: whatever leads to another place, the focus is on the chosen day in the picture, and the next key counts there`, async () => {
    await pages.open(scene({ step, date: start }), { width, height: 820 }, async (page) => {
      for (const way of Object.keys(WAYS) as Way[]) {
        await page.evaluate(
          (place) => {
            // The place it was given last is none to go to, so another one comes first.
            window.calendarPage.setPlace({ ...place, date: "2040-01-01" });
            window.calendarPage.setPlace(place);
          },
          { step, date: start },
        );
        await rested(page);
        await page.locator(`.k2-tcal-area [data-day="${start}"]`).focus();
        await WAYS[way](page);
        await rested(page);
        const same = { Today: "h", next: "j", previous: "k" } as const;
        const at = await focus(page);
        const wanted = leads[way in same ? same[way as keyof typeof same] : way] ?? at.day!;
        const stands = (day: string, seen: Awaited<ReturnType<typeof focus>>) =>
          expect({ way, ...seen, name: seen.name?.startsWith(words.date(dayOfKey(day), { weekday: "long" })) }).toEqual({
            way,
            day,
            shows: true,
            name: true,
            stops: [day],
          });
        stands(wanted, at);
        if (way === "swipe") expect(at.day).not.toBe(start);
        for (const [name, by] of [
          ["ArrowRight", 1],
          ["ArrowLeft", 0],
          ["ArrowDown", 7],
          ["ArrowUp", 0],
        ] as const) {
          await page.keyboard.press(name);
          await rested(page);
          stands(keyOfDay(dayOfKey(wanted) + by), await focus(page));
        }
        const said = words.date(dayOfKey(wanted), { weekday: "long", year: false });
        if (step === "year") {
          await page.keyboard.press("Enter");
          await settled(page);
          expect([await page.locator(".k2-tcal").getAttribute("data-step"), (await focus(page)).day]).toEqual(["month", wanted]);
          expect(await title(page)).toBe(words.month(Math.floor(Number(wanted.slice(0, 4))) * 12 + Number(wanted.slice(5, 7)) - 1));
        } else {
          await page.keyboard.press("Space");
          expect(await page.locator(width < 560 ? ".k2-tcal-chosen h3" : ".k2-tcal-window h4").innerText()).toBe(said);
          await page.keyboard.press("Escape");
        }
      }
    });
  }, 90_000);
}

test("list: back at its first day the focus is there too, and it goes along into another step", async () => {
  await pages.open(scene({ step: "list", date: "2027-03-10" }), { width: 1126, height: 420 }, async (page) => {
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset);
    const down = page.locator('[data-open-day="2027-04-05"]');
    for (const way of ["h", "Today"] as const) {
      await down.focus();
      await rested(page);
      expect(await page.locator(".k2-tcal-list").evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
      await WAYS[way](page);
      await rested(page);
      expect({ way, day: (await focused()).openDay }).toEqual({ way, day: "2027-03-10" });
      expect(await page.locator(".k2-tcal-list").evaluate((list) => list.scrollTop)).toBe(0);
    }
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-06-15" }));
    await rested(page);
    expect((await focus(page)).day).toBe("2027-06-15");
    await page.evaluate(() => window.calendarPage.setPlace({ step: "list", date: "2027-06-15" }));
    await rested(page);
    expect((await focused()).openDay).toBe("2027-03-10");
    await page.keyboard.press("Enter");
    await settled(page);
    expect((await focus(page)).day).toBe("2027-03-10");
  });
}, 30_000);

test("a focus that is not on a day stays where it is", async () => {
  for (const [step, width] of [
    ["year", 1126],
    ["month", 390],
  ] as const) {
    await pages.open(scene({ step, date: "2028-05-31" }), { width, height: 820 }, async (page) => {
      const next = page.locator(".k2-tcal-arrow").last();
      await next.focus();
      await page.keyboard.press("Enter");
      await rested(page);
      expect(await next.evaluate((button) => button === document.activeElement)).toBe(true);
      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await WAYS.page(page);
      await rested(page);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      expect((await focus(page)).stops).toEqual(["2031-08-31"]);
    });
  }
}, 20_000);
