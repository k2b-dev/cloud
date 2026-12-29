import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import { newWindow } from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/** The commands that the calendar gives its page, the dialogs they open, and the color of the application. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  locale: "en",
  step: "week",
  date: "2027-03-10",
  events: shopEvents(),
  edits: "apply",
  createKinds: ["event", "task"],
  ...rest,
});
const run = (page: Page, id: string) => page.evaluate((id) => window.calendarPage.commands.find((command) => command.id === id)!.run(), id);
const ids = (page: Page) => page.evaluate(() => window.calendarPage.commands.map(({ id }) => id));
/** The page hears of a place once the calendar stands there. */
const reaches = (page: Page, step: string, date?: string) =>
  page.waitForFunction(({ step, date }) => window.calendarPage.known.step === step && (!date || window.calendarPage.known.date === date), {
    step,
    date,
  });

test("a command does what a click does: the next days, a step, the step beside it, and back to today", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await settled(page);
    await run(page, "calendar.next");
    await reaches(page, "week", "2027-03-17");
    await run(page, "calendar.previous");
    await reaches(page, "week", "2027-03-10");
    await run(page, "calendar.step.month");
    await reaches(page, "month", "2027-03-10");
    await run(page, "calendar.zoom-in");
    await reaches(page, "4weeks");
    await run(page, "calendar.zoom-out");
    await reaches(page, "month");
    await run(page, "calendar.next");
    // Another month stands on its first day.
    await reaches(page, "month", "2027-04-01");
    await run(page, "calendar.today");
    await reaches(page, "month", "2027-03-10");
  });
}, 30_000);

test("Go to reads a date as people write it, says which day it found, and goes there", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await run(page, "calendar.goto");
    const dialog = page.getByRole("dialog", { name: "Go to" });
    const go = dialog.getByRole("button", { name: "Go", exact: true });
    await dialog.getByRole("textbox").fill("someday");
    expect(await go.isDisabled()).toBe(true);
    await dialog.getByRole("textbox").fill("3/15/2028");
    await dialog.getByText("Wednesday, March 15, 2028").waitFor();
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await reaches(page, "week", "2028-03-15");
  });
}, 30_000);

test("while a title is typed no command has a key, and who may only read gets none for something new", async () => {
  const keys = (page: Page) => page.evaluate(() => window.calendarPage.commands.filter(({ shortcut }) => shortcut).length);
  await pages.open(scene(), WIDE, async (page) => {
    expect((await ids(page)).slice(-2)).toEqual(["calendar.new.event", "calendar.new.task"]);
    const before = await keys(page);
    expect(before).toBeGreaterThan(0);
    await run(page, "calendar.new.task");
    await settled(page);
    expect((await newWindow(page))?.typing).toBe(true);
    expect(await keys(page)).toBe(0);
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await keys(page)).toBe(before);
  });
  await pages.open(scene({ edits: undefined }), WIDE, async (page) => {
    expect((await ids(page)).filter((id) => id.startsWith("calendar.new"))).toEqual([]);
  });
}, 30_000);

test("today takes the color of the application", async () => {
  const mark = (page: Page) =>
    page.locator(".k2-tcal-heads[data-front] [data-today] .k2-tcal-number").evaluateAll((all) =>
      all.map((part) => {
        return `${getComputedStyle(part).color} on ${getComputedStyle(part, "::before").backgroundColor}`;
      }),
    );
  const colors: string[][] = [];
  for (const accent of [undefined, "#16a34a", "#db2777"])
    await pages.open(scene({ accent }), WIDE, async (page) => {
      await settled(page);
      colors.push(await mark(page));
    });
  expect(colors[0]!.length).toBeGreaterThan(0);
  expect(new Set(colors.map((one) => one.join())).size).toBe(3);
}, 30_000);
