import { afterAll, beforeAll, expect, test } from "bun:test";
import { launchHookMs } from "../../../test/browser";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { TimeCalendarStep } from "./types";

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const PHONE = { width: 390, height: 780 };
const KEY = "2027-03-12";
const all = Array.from({ length: 9 }, (_, at) => ({
  id: `n${at}`,
  title: `Termin ${at}`,
  start: `${KEY}T${String(9 + at).padStart(2, "0")}:00`,
  end: `${KEY}T${String(9 + at).padStart(2, "0")}:45`,
}));
/** The same nine events of one day, as an application can give them. */
const CASES = [
  { gives: "all events", events: all, omitted: undefined },
  { gives: "only their number", events: [], omitted: { [KEY]: 9 } },
  { gives: "two events and the number of the others", events: all.slice(0, 2), omitted: { [KEY]: 7 } },
];
/** Where each picture shows the entries of a day, and what marks a day in it. Days with hours are not drawn yet. */
const DAY = `.k2-tcal-area [data-day="${KEY}"]`;
const LIST = `[data-list-day="${KEY}"]`;
const PICTURES: { step: TimeCalendarStep; size: typeof WIDE; entries: string; mark: string }[] = [
  ...(["week", "2weeks", "3weeks", "4weeks", "month"] as const).map((step) => ({
    step,
    size: WIDE,
    entries: DAY,
    mark: `${DAY} :is(.k2-tcal-entry, .k2-tcal-more)`,
  })),
  { step: "year", size: WIDE, entries: "", mark: `${DAY}[data-busy]` },
  { step: "list", size: WIDE, entries: LIST, mark: `${LIST} :is([data-entry], [data-more])` },
  { step: "week", size: PHONE, entries: ".k2-tcal-chosen", mark: `${DAY} .k2-tcal-dots > i` },
  { step: "month", size: PHONE, entries: ".k2-tcal-chosen", mark: `${DAY} .k2-tcal-dots > i` },
  { step: "year", size: PHONE, entries: "", mark: `${DAY}[data-busy]` },
  { step: "list", size: PHONE, entries: LIST, mark: `${LIST} :is([data-entry], [data-more])` },
];

for (const { gives, events, omitted } of CASES) {
  test(`every picture shows a day and all of its events when the application gives ${gives}`, async () => {
    for (const { step, size, entries, mark } of PICTURES) {
      await pages.open({ views: "real", step, date: KEY, events, omitted, times: false }, size, async (page) => {
        const where = `${step} ${size.width}`;
        expect({ where, step: await page.locator(".k2-tcal").getAttribute("data-step") }).toEqual({ where, step });
        expect({ where, marked: (await page.locator(mark).filter({ visible: true }).count()) > 0 }).toEqual({ where, marked: true });
        // nothing after the last day is true, nothing on it or before it is not
        const words = (await page.locator(".k2-tcal-area").innerText()).replace(/\s+/g, " ");
        expect({ where, claims: words.match(/Keine Termine|(Ab heute|Bis [^.]*\.[^.]*) ist nichts/)?.[0] ?? "" }).toEqual({
          where,
          claims: "",
        });
        if (!entries) {
          expect(await page.locator(DAY).getAttribute("aria-label")).toBe("Freitag, 12. März 2027, 9 Termine");
          return;
        }
        const seen = await page.locator(`${entries} [data-entry]`).filter({ visible: true }).count();
        const more = page.locator(`${entries} [data-more="${KEY}"]`).filter({ visible: true });
        const further = (await more.count()) ? Number.parseInt(await more.innerText(), 10) : 0;
        expect({ where, total: seen + further }).toEqual({ where, total: 9 });
        if (omitted) expect(further).toBeGreaterThanOrEqual(omitted[KEY]!);
        if (!further) return;
        await more.click();
        const window = page.locator('.k2-tcal-window[data-kind="day"]');
        expect({ where, title: await window.locator("h4").innerText() }).toEqual({ where, title: "Freitag, 12. März" });
        expect(await window.innerText()).not.toContain("Keine Termine");
        await page.evaluate((events) => globalThis.window.calendarPage.days[0]?.answer(events), all);
        await page.waitForFunction(() => document.querySelectorAll(".k2-tcal-window [data-entry]").length === 9);
      });
    }
  }, 60_000);
}

test("the window of a day whose other events nobody can give says that they are there", async () => {
  await pages.open({ views: "real", step: "list", date: KEY, events: [], omitted: { [KEY]: 9 }, loadsDays: false }, WIDE, async (page) => {
    await page.locator(`${LIST} [data-more]`).click();
    expect(await page.locator(".k2-tcal-window p").allInnerTexts()).toEqual(["+9 weitere"]);
  });
}, 20_000);
