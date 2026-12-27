import { describe, expect, test } from "bun:test";
import { dates } from "@k2b/stdlib";
import { browserName, settled } from "../../../../../../../../../packages/ui/test/browser";
import {
  alignedFirst,
  blockRequests,
  chooseView,
  clickDay,
  dateConfigFor,
  day,
  desktop,
  focusedDay,
  open,
  scrollWeek,
  selectedDays,
  settle,
  shoot,
  steer,
  waitFor,
} from "./calendar-month.browser-fixture";

// Scrolling and paging: which weeks are loaded and shown, and what follows them.
describe(`Spaces month view in ${browserName}`, () => {
  test("scrolling loads eight-week blocks over HTTP and retains the shown entries during the pending request", async () => {
    const page = await open(desktop);
    let release: () => void = () => {};
    try {
      blockRequests.length = 0;
      const gate = new Promise<void>((done) => {
        release = done;
      });
      steer.blockGate = () => gate;
      await scrollWeek(page, "2026-10-26");
      await waitFor(() => blockRequests.length > 0, "the next eight-week block");
      const request = blockRequests[0]!;
      expect(request.pathname).toBe("/api/spaces/workspace/view");
      expect(request.searchParams.get("href")).toContain("cv=month");
      expect(request.searchParams.get("includeTray")).toBe("false");
      const from = dates.formatDateKey(new Date(request.searchParams.get("from")!), dateConfigFor("en"));
      const to = dates.formatDateKey(new Date(request.searchParams.get("to")!), dateConfigFor("en"));
      expect((Date.parse(to) - Date.parse(from)) / 86400000).toBe(56);
      // Whenever the page changes, the autumn break is still in its row: no change empties the shown weeks.
      const entries = page.locator('[data-week-key="2026-10-26"] [data-space-item-id="Break1"]');
      expect(await entries.count()).toBe(1);
      await page.evaluate(() => {
        const track = document.querySelector(".k2b-calendar-month__track")!;
        new MutationObserver(() => {
          if (!track.querySelector('[data-week-key="2026-10-26"] [data-space-item-id="Break1"]'))
            track.setAttribute("data-emptied", "true");
        }).observe(track, { childList: true, subtree: true });
      });
      await settle(page);
      release();
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-month__track")?.getAttribute("style")?.includes("24"));
      await settle(page);
      expect(await page.locator(".k2b-calendar-month__track").getAttribute("data-emptied")).toBeNull();
      expect(await entries.count()).toBe(1);
    } finally {
      steer.blockGate = null;
      release();
      await page.context().close();
    }
  }, 60_000);

  // #1085: the month holds at most a year of weeks. Past it the far end lets go of a block as the next one comes, so Next
  // and Previous keep setting each month's first week on top and never wait for weeks that cannot come.
  test("desktop: Next and Previous step on past a year of loaded weeks, each month's first week on top", async () => {
    const page = await open(desktop);
    const month = (step: number) => new Date(Date.UTC(2026, 9 + step, 1)).toISOString().slice(0, 7);
    try {
      for (const [label, steps] of [
        ["Next", [...Array(15).keys()].map((step) => step + 1)],
        ["Previous", [...Array(15).keys()].map((step) => 14 - step)],
      ] as const)
        for (const step of steps) {
          await page.locator(`.k2b-calendar-header__nav-button[aria-label="${label}"]`).click();
          await page.waitForURL(new RegExp(`cd=${month(step)}`));
          await alignedFirst(page, `${month(step)}-01`);
        }
    } finally {
      await page.context().close();
    }
  }, 120_000);

  test("count follows visible week days, URL follows month focus, and selection survives scrolling away and back", async () => {
    const page = await open(desktop);
    try {
      await clickDay(page, "2026-10-16");
      await page.waitForURL(/cd=2026-10-16/);
      await page.keyboard.press("Escape");
      await scrollWeek(page, "2026-10-19");
      // Oct 19 through Nov 22 paint the trip, recap, and autumn break from the fixture.
      await page.waitForFunction(
        (text) => document.querySelector('[data-k2-part="FilterBar"] [data-slot="end"] > span:first-child')?.textContent?.includes(text),
        "3 entries",
      );
      await page.waitForURL(/cd=2026-11-01/);
      await shoot(page, "month-midscroll-en");
      await settled(page);
      expect(await page.locator(day("2026-10-16")).getAttribute("aria-selected")).toBe("true");
      await scrollWeek(page, "2026-11-02");
      // Nov 2 through Dec 6 contain only the last two days of the autumn break.
      await page.waitForFunction(
        (text) => document.querySelector('[data-k2-part="FilterBar"] [data-slot="end"] > span:first-child')?.textContent?.includes(text),
        "1 entry",
      );
      await clickDay(page, "2026-11-03");
      await page.waitForURL(/cd=2026-11-03/);
      await page.keyboard.press("Escape");
      await scrollWeek(page, "2026-09-28");
      await page.waitForURL(/cd=2026-10-09/);
      await scrollWeek(page, "2026-11-02");
      await page.waitForURL(/cd=2026-11-03/);
      expect(await page.locator(day("2026-11-03")).getAttribute("aria-selected")).toBe("true");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: the view is a quiet value menu that keeps the width of its longest view", async () => {
    const page = await open(desktop);
    try {
      const width = async () => (await page.locator(".sp-cal-view").boundingBox())!.width;
      const month = await width();
      expect(await page.locator(".k2b-calendar-header").getByRole("button", { name: "Month", exact: true }).count()).toBe(1);
      await chooseView(page, "Day");
      await page.waitForURL(/cv=day/);
      await page.locator(".k2b-calendar-header").getByRole("button", { name: "Day", exact: true }).waitFor();
      expect(await width()).toBe(month);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: the views open at the selected day, the week number opens its week, and Page Down aligns the next month with the keys", async () => {
    const page = await open(desktop);
    try {
      await clickDay(page, "2026-10-16");
      expect(await page.locator('[data-week-key="2026-09-28"] .k2b-calendar-month__week-link').getAttribute("aria-label")).toBe(
        "Week 40, open week",
      );
      expect(await page.locator('[data-week-key="2026-10-12"] .k2b-calendar-month__week-link').getAttribute("href")).toContain(
        "cv=week&cd=2026-10-12",
      );

      await page.keyboard.press("Escape");
      await page.keyboard.press("PageDown");
      await page.waitForURL(/cd=2026-11-16/);
      await page.waitForFunction(
        () => document.querySelector("[aria-selected='true']")?.getAttribute("data-calendar-day-key") === "2026-11-16",
      );
      expect(await focusedDay(page)).toBe("2026-11-16");
      await alignedFirst(page, "2026-11-01");
      // The arrows leave the shown month the same way.
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      expect(await selectedDays(page)).toEqual(["2026-10-26"]);
      // From a day the other month lacks, Page Up lands on that month's last day: October 31 shows in November's grid.
      await clickDay(page, "2026-10-31");
      await page.keyboard.press("Escape");
      await page.keyboard.press("PageUp");
      await page.waitForURL(/cd=2026-09-30/);
      await page.waitForFunction(
        () => document.querySelector("[aria-selected='true']")?.getAttribute("data-calendar-day-key") === "2026-09-30",
      );
      // The page's view menu opens another view at the selected day.
      await clickDay(page, "2026-09-16");
      await page.keyboard.press("Escape");
      await chooseView(page, "Day");
      await page.waitForURL(/cv=day&cd=2026-09-16/);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
