import type { Page } from "playwright";
import type { TimeCalendarEvent } from "../src/v2/time-calendar/types";
import { settled } from "./browser";
import { shopEvents } from "./time-calendar-events";
import type { CalendarScene } from "./v2-time-calendar.fixture";

// What focus.browser.test.ts and focus-press.browser.test.ts of the time calendar share: the scene, what can change
// under a person's hand, and where the focus is then.

export const DAY = "2027-03-10";
export const STEPS = ["month", "3weeks"] as const;
export const SIZE = { width: 1440, height: 900 };
export const scene = (rest: CalendarScene): CalendarScene => ({ views: "real", date: DAY, events: shopEvents(), ...rest });

/** Earlier on the day than everything else there, so that the rest goes behind "+n more". */
export const crowd = (count: number, kind: TimeCalendarEvent["kind"] = "event"): TimeCalendarEvent[] =>
  Array.from({ length: count }, (_, at) => ({
    id: `early${at}`,
    title: `Früh ${at + 1}`,
    kind,
    start: `${DAY}T00:${String(at).padStart(2, "0")}`,
    ...(kind === "event" && { end: `${DAY}T00:45` }),
  }));
export const setEvents = (page: Page, events: TimeCalendarEvent[]) => page.evaluate((next) => window.calendarPage.setEvents(next), events);
export const costs = (page: Page) => page.locator('.k2-tcal-area [data-entry="costs"]');
export const more = (page: Page) => page.locator(`.k2-tcal-area [data-more="${DAY}"]`);
export const shownWindow = (page: Page) => page.locator(".k2-tcal-window");

/** What has the focus: an entry, "+n more", a day, or where else it is. */
export const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const { entry, day, more } = element.dataset;
    const inside = element.closest(".k2-tcal-window") ? " in the window" : "";
    return `${entry ?? day ?? (more ? "more" : element === document.body ? "the page" : element.className)}${inside}`;
  });
/** `j` goes to the next page, as long as the calendar hears the key. */
export const works = async (page: Page) => {
  const from = () => page.evaluate(() => window.calendarPage.calendar!.from());
  const before = await from();
  await page.keyboard.press("j");
  return (await from()) > before;
};
/**
 * Waits until the picture has not moved for a while, the weeks, the hours or the year that zooming led to. A band that stretches or
 * straightens itself is not there yet, and after a gesture it stands still for up to 0.8 seconds before it does. As long as
 * a gesture lasts, the slider leans with it and glides to its step only afterwards. It counts how often it has looked and
 * not the time: a busy machine can hold a page for a second, and nothing has moved then because nothing could.
 */
export const rested = async (page: Page, cause: string) => {
  // settled: this is the wait itself
  await page.evaluate(
    async (looks) => {
      const at = () => {
        const shown = document.querySelector<HTMLElement>(".k2-tcal-band, .k2-tcal-hours-scroll, .k2-tcal-year")!;
        const { scrollLeft, scrollTop, scrollHeight, style, dataset } = shown;
        const leans = document.querySelector(".k2-tcal-slider")!.hasAttribute("data-dragging");
        return `${shown.className} ${scrollLeft} ${scrollTop} ${scrollHeight} ${style.gridAutoRows} ${style.transform} ${leans} ${dataset.free}`;
      };
      for (let [before, same, tries] = [at(), 0, 0]; tries < 200; tries++) {
        await new Promise((done) => setTimeout(done, 50));
        await new Promise(requestAnimationFrame);
        if (at() !== before) [before, same] = [at(), 0];
        else if (++same >= looks && before.endsWith("false undefined")) return;
      }
      throw new Error(`the picture never came to rest: ${at()}`);
    },
    /wheel|pinch/.test(cause) ? 18 : 5,
  );
  await settled(page);
};
type At = { x: number; y: number };
/** Moves the weeks below the pointer, which is on them and not on the small window, or presses on something at `at`. */
export const move = async (page: Page, how: "wheel" | "pinch in" | "pinch out", at?: At) => {
  if (!at) await page.mouse.move(300, 800);
  if (how === "wheel") {
    for (let turn = 0; turn < 4; turn++) await page.mouse.wheel(0, 40);
    return;
  }
  // settled: the fingers move, and what follows is waited for by whoever calls this
  await page.evaluate(
    async ({ deltaY, x, y }) => {
      for (let turn = 0; turn < 8; turn++) {
        await new Promise(requestAnimationFrame);
        const step = { ctrlKey: true, deltaY, clientX: x, clientY: y, bubbles: true, cancelable: true };
        document.elementFromPoint(x, y)!.dispatchEvent(new WheelEvent("wheel", step));
      }
    },
    { deltaY: 9 * (how === "pinch in" ? -1 : 1), ...(at ?? { x: 300, y: 800 }) },
  );
};

export const without = shopEvents().filter(({ id }) => id !== "costs");
export const full = [...shopEvents(), ...crowd(14)];
/** What has the focus, with the events that are there then. */
export const THINGS = {
  event: { events: shopEvents(), focus: (page: Page) => costs(page).focus() },
  "+n more": { events: full, focus: (page: Page) => more(page).focus() },
  day: { events: shopEvents(), focus: (page: Page) => page.locator(`.k2-tcal-area [data-day="${DAY}"]`).focus() },
  card: { events: shopEvents(), focus: (page: Page) => costs(page).click() },
  list: { events: full, focus: (page: Page) => more(page).click() },
} as const;
export const setPlace = (page: Page, step: "2weeks" | "month") =>
  page.evaluate((step) => window.calendarPage.setPlace({ step, date: "2027-03-10" }), step);
/** The page can hear of its new size later. Weeks without room for them then make way for the month, and a window stays open. */
const resize = async (page: Page, size: { width: number; height: number }) => {
  await page.setViewportSize(size);
  await page.waitForFunction(({ width, height }) => {
    const known = window.calendarPage.calendar!.size();
    return known.width === width && known.height === height;
  }, size);
};
/** What takes it away. The first ones are done at once, and the others set the weeks in motion. */
export const DATA = {
  "event gone": (page: Page) => setEvents(page, without),
  "event moved": (page: Page) =>
    setEvents(page, [
      ...without,
      { ...shopEvents().find(({ id }) => id === "costs")!, start: "2027-03-18T09:30", end: "2027-03-18T11:00" },
    ]),
  'event behind "+n more"': (page: Page) => setEvents(page, full),
  '"+n more" gone': (page: Page) => setEvents(page, shopEvents()),
  "everything gone": (page: Page) => setEvents(page, []),
} as const;
export const MOTION = {
  wheel: (page: Page, at?: At) => move(page, "wheel", at),
  "pinch in": (page: Page, at?: At) => move(page, "pinch in", at),
  "pinch out": (page: Page, at?: At) => move(page, "pinch out", at),
  "pinch into the hours and back": async (page: Page, at?: At) => {
    do {
      await move(page, "pinch in", at);
      await rested(page, "pinch in");
    } while (!(await page.locator(".k2-tcal-hours-scroll").count()));
    await move(page, "pinch out", at);
    await page.locator(".k2-tcal-band").waitFor();
  },
  "another step": (page: Page) => setPlace(page, "2weeks"),
  "another start of the week": (page: Page) => page.evaluate(() => window.calendarPage.setWeekStart(0)),
  "a place years away": (page: Page) =>
    page.evaluate(() => window.calendarPage.setPlace({ step: window.calendarPage.calendar!.chosen(), date: "2031-05-14" })),
  "another width": (page: Page) => resize(page, { width: 700, height: 900 }),
  "another height": (page: Page) => resize(page, { width: 1440, height: 470 }),
  "hidden for a moment": async (page: Page) => {
    const show = (display: string) =>
      page.evaluate((display) => {
        document.querySelector<HTMLElement>("#root")!.style.display = display;
      }, display);
    await show("none");
    await settled(page);
    await page.waitForTimeout(100);
    await show("");
    await settled(page);
  },
} as const;
