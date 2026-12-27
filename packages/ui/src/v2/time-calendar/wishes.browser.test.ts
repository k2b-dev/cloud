import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";
import type { TimeCalendarPlace } from "./types";

/**
 * The application wants to go somewhere while the calendar still moves. Whatever moves ends first, so in the end the
 * calendar looks like one that was opened there. The real band, and the test's own clock.
 */
let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

/** Runs in the page: everything that a place decides about the picture. */
const look = () => {
  const calendar = window.calendarPage.calendar!;
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const band = find(".k2-tcal-band");
  const box = band.getBoundingClientRect();
  const rows = [...document.querySelectorAll<HTMLElement>(".k2-tcal-week")].flatMap((week) => {
    const { top, bottom, height } = week.getBoundingClientRect();
    const isShown = bottom > box.top + 1 && top < box.bottom - 1;
    return isShown ? [`${week.dataset.week} ${Math.round(top - box.top)} ${Math.round(height)}`] : [];
  });
  return {
    step: calendar.step(),
    day: calendar.day(),
    from: calendar.from(),
    title: find(".k2-tcal-heading").innerText,
    chosen: find('.k2-tcal-step[aria-checked="true"]')?.dataset.step,
    face: find(".k2-tcal-face > i").style.clipPath,
    band: `${Math.round(box.top)} ${Math.round(box.height)} ${"free" in band.dataset}`,
    rows,
  };
};
type Look = ReturnType<typeof look>;

/** Lets the time run until nothing has changed for four frames and a second. */
const rested = (page: Page): Promise<Look> =>
  page.evaluate(async () => {
    const look: () => Look = Reflect.get(window, "look");
    let last = "";
    for (let [same, frames] = [0, 0]; same < 4; frames++) {
      if (frames > 400) throw new Error(`never rested: ${last}`);
      window.calendarPage.clock!.run(250);
      await new Promise(requestAnimationFrame);
      const now = JSON.stringify([look(), document.querySelector(".k2-tcal-band")!.scrollTop]);
      same = now === last ? same + 1 : 0;
      last = now;
    }
    return look();
  });

const STARTS: TimeCalendarPlace[] = [
  { step: "2weeks", date: "2027-03-17" },
  { step: "month", date: "2027-03-17" },
];
const SIZE = { width: 1126, height: 820 };
const sceneAt = ({ step, date }: TimeCalendarPlace): CalendarScene => ({ views: "real", manual: true, events: shopEvents(), step, date });
const opened = (place: TimeCalendarPlace, run: (page: Page) => Promise<void>) =>
  pages.open(sceneAt(place), SIZE, async (page) => {
    await page.evaluate(`window.look = ${look}`);
    await rested(page);
    await run(page);
  });

/** Zooms over the middle of the first week, one frame after each part but the last. */
const wheel = (page: Page, ways: number[]) =>
  page.evaluate((ways) => {
    const { left, top, width } = document.querySelector(".k2-tcal-band")!.getBoundingClientRect();
    const place = { clientX: left + width * 0.4, clientY: top + 40 };
    for (const [at, deltaY] of ways.entries()) {
      if (at) window.calendarPage.clock!.run(16);
      const event = new WheelEvent("wheel", { ...place, deltaY, ctrlKey: true, bubbles: true, cancelable: true });
      document.elementFromPoint(place.clientX, place.clientY)!.dispatchEvent(event);
    }
  }, ways);
const press = (page: Page, selector: string) =>
  page.evaluate((selector) => document.querySelector<HTMLElement>(selector)!.click(), selector);
const MOVEMENTS: Record<string, (page: Page) => Promise<unknown>> = {
  "a pinch in": (page) => wheel(page, [-4, -4, -4, -4, -4]),
  "a pinch out": (page) => wheel(page, [4, 4, 4, 4, 4]),
  "a notch in": (page) => wheel(page, [-120]),
  "a notch out": (page) => wheel(page, [120]),
  "the arrow": (page) => press(page, ".k2-tcal-arrow:last-child"),
  Today: (page) => press(page, ".k2-tcal-today"),
  "another step": (page) => press(page, '.k2-tcal-step[data-step="3weeks"]'),
  "rolling by hand": (page) => page.evaluate(() => document.querySelector(".k2-tcal-band")!.scrollBy({ top: 300, behavior: "smooth" })),
  "the pulled slider": async (page) => {
    const middle = async (selector: string) => {
      const { x, y, width, height } = (await page.locator(selector).boundingBox())!;
      return [x + width / 2, y + height / 2] as const;
    };
    await page.mouse.move(...(await middle('.k2-tcal-step[aria-checked="true"]')));
    await page.mouse.down();
    await page.mouse.move(...(await middle('.k2-tcal-step[data-step="3weeks"]')), { steps: 3 });
  },
  "an open card": (page) => page.locator('.k2-tcal-week[data-week="2027-03-15"] [data-entry]').first().click(),
};
const wait = (page: Page, time: number) =>
  page.evaluate(async (time) => {
    for (let passed = 0; passed < time; passed += 10) {
      window.calendarPage.clock!.run(10);
      await new Promise(requestAnimationFrame);
    }
  }, time);

for (const start of STARTS) {
  const other = start.step === "month" ? "2weeks" : "month";
  const WISHES: Record<string, TimeCalendarPlace> = {
    "the very same place": start,
    "the same step with another date": { ...start, date: "2027-08-18" },
    "another step": { step: other, date: "2027-08-18" },
  };
  test(`${start.step}: a place that the application goes to in the middle of a movement looks like one that was opened`, async () => {
    const wrong: string[] = [];
    const run = async ([wish, place]: [string, TimeCalendarPlace]) => {
      let fresh: Look | undefined;
      await opened(place, async (page) => {
        fresh = await rested(page);
      });
      expect(fresh!.rows).toHaveLength(place.step === "month" ? 6 : 2);
      await opened(start, async (page) => {
        const go = (place: TimeCalendarPlace) => page.evaluate((place) => window.calendarPage.setPlace(place), place);
        for (const [name, move] of Object.entries(MOVEMENTS)) {
          for (const time of [30, 100]) {
            const compare = async (when: string) => {
              const now = await rested(page);
              if (!Bun.deepEquals(now, fresh))
                wrong.push(`${name}, ${wish} after ${time} ms${when}: ${JSON.stringify(now)} instead of ${JSON.stringify(fresh)}`);
            };
            await go(start);
            await rested(page);
            await move(page);
            await wait(page, time);
            await go(place);
            await compare("");
            await page.mouse.up();
            if (name === "the pulled slider") await compare(", let go");
            await page.keyboard.press("Escape");
          }
        }
      });
    };
    await Promise.all(Object.entries(WISHES).map(run));
    expect(wrong).toEqual([]);
  }, 60_000);
}
