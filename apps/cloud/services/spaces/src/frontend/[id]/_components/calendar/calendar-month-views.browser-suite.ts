import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { browserName } from "../../../../../../../../../packages/ui/test/browser";
import {
  bars,
  box,
  desktop,
  filterBarLines,
  monthHref,
  open,
  periodTitle,
  phone,
  rememberedCalendarView,
  shoot,
  shots,
  steer,
  viewRequests,
} from "./calendar-month.browser-fixture";

// Views: the phone's compact month, links to other steps, a view that cannot load, and every view's picture.
describe(`Spaces month view in ${browserName}`, () => {
  test("phone at 390px shows the compact month with dots and the chosen day's agenda; a day opens by a tap", async () => {
    const page = await open(phone);
    try {
      // The approved mockup v7 ("Phone"): the toolbar reads "Today ‹ › October 2026" whole, with the view and the filter
      // as named symbols beside it; then six weeks of day links with dots, then the agenda in My work's rows.
      expect(await periodTitle(page)).toEqual({ text: "October 2026", whole: true });
      await page.locator(".k2b-calendar-header").getByRole("button", { name: "Calendar view: Month" }).waitFor();
      await page.locator(".k2b-calendar-month").waitFor({ state: "hidden" });
      const days = page.locator(".sp-cal-phone .sp-cal-pd");
      expect(await days.count()).toBe(42);
      expect(await page.locator('.sp-cal-phone .sp-cal-pd[aria-current="date"]').count()).toBe(1);
      await shoot(page, "phone-390-en-compact-month");
      await page.locator('.sp-cal-phone .sp-cal-pd[href*="cd=2026-10-16"]').tap();
      await page.waitForURL(/cd=2026-10-16/);
      expect(await page.locator('.sp-cal-phone .sp-cal-pd[aria-current="date"]').getAttribute("href")).toContain("cd=2026-10-16");
      // nothing stands from the chosen day to the end of its week: one motif with its sentence takes the agenda's place
      await page.locator('.sp-cal-agenda [data-k2-part="Empty"]', { hasText: /^Nothing planned for Fri 16 – Sun / }).waitFor();
      expect(await page.locator('.sp-cal-agenda [data-k2-part="Illustration"]').getAttribute("data-name")).toBe("calendar");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  // One step on each device; filter.test.ts names the view of every step.
  for (const [name, view, step] of [
    ["desktop", desktop, "3weeks"],
    ["phone", phone, "list"],
  ] as const)
    test(`${name}: a link to a step this calendar cannot draw opens the month and leaves the remembered view alone`, async () => {
      const asked = viewRequests.length;
      // The desktop also reads the window behind its first picture, under the view it draws.
      const page = await open(view, { href: monthHref("2026-10-09", step), firstPicture: name === "desktop" });
      try {
        const opened = page.url();
        const showsMonth = () =>
          page
            .locator(".k2b-calendar-header")
            .getByRole("button", { name: /Month$/ })
            .waitFor();
        await showsMonth();
        expect(await rememberedCalendarView(page)).toBeNull();
        await shoot(page, `${name}-${view.width}-en-opened-as-${step}`);
        // The Space was left in the day; the month that stands in for the step is nobody's choice.
        await page.evaluate(() => {
          const settings = { spaces: { Space1: { view: "calendar", hideSettings: false, calendarView: "day" } } };
          document.cookie = `settings-app-spaces=${encodeURIComponent(JSON.stringify(settings))}; path=/`;
        });
        await page.reload();
        await showsMonth();
        await page.waitForLoadState("networkidle");
        expect(page.url()).toBe(opened);
        expect(await rememberedCalendarView(page)).toBe("day");
        // Its menu offers what the calendar draws, and a choice there is remembered.
        await page
          .locator(".k2b-calendar-header")
          .getByRole("button", { name: /Month$/ })
          .click();
        const menu = page.locator('[data-k2-part="Menu"]');
        await menu.getByText("Week", { exact: true }).waitFor();
        expect((await menu.getByRole("menuitemradio").allTextContents()).map((text) => text.trim())).toEqual([
          "Day",
          "Week",
          "Month",
          "Year",
        ]);
        await menu.getByText("Week", { exact: true }).click();
        await page.waitForURL(/cv=week/);
        expect(await rememberedCalendarView(page)).toBe("week");
        await page.goBack();
        await showsMonth();
        expect(page.url()).toBe(opened);
        expect(await rememberedCalendarView(page)).toBe("week");
        // Every read asked for the days of a view the page draws.
        const views = viewRequests.slice(asked).map((href) => new URL(href, "http://spaces.local").searchParams.get("cv"));
        expect(views.length).toBeGreaterThan(0);
        expect(views.filter((read) => read !== "month" && read !== "week")).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

  for (const [name, view] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const)
    test(`${name}: a view that cannot load keeps the month and says so in a toast whose Try again opens the view`, async () => {
      const page = await open(view);
      steer.weekUnavailable = true;
      try {
        // The Space opens its calendar next in the view it was left in (#1177): only a view that loaded counts.
        expect(await rememberedCalendarView(page)).toBe("month");
        // The day on screen stays in the address throughout: on the phone the month grid that the compact month stands
        // in for is hidden, and once reported its first loaded week, so the week opened two months early (#6321).
        const day = new URL(page.url()).searchParams.get("cd");
        expect(day).toBe("2026-10-09");
        await page
          .locator(".k2b-calendar-header")
          .getByRole("button", { name: /Month$/ })
          .click();
        expect(new URL(page.url()).searchParams.get("cd")).toBe(day);
        await page.locator('[data-k2-part="Menu"]').getByText("Week", { exact: true }).click();
        // Whatever tells the reader, a toast or a dialog, is on screen before the picture.
        const dialog = page.getByRole("dialog").or(page.getByRole("alertdialog"));
        const toast = page.locator('[data-k2-part="Toast"]').filter({ hasText: "Could not refresh workspace view" });
        await toast.or(dialog).first().waitFor();
        expect(await dialog.count()).toBe(0);
        // The toast closes by itself after 5 s; the focus on its Try again holds it, as it holds it for a reader who
        // goes there, so the steps below never race that timer (#6321: the phone's slower picture outlasted it).
        await toast.getByRole("button", { name: "Try again", exact: true }).focus();
        await shoot(page, `${name}-${view.width}-en-view-unavailable`);
        await toast.waitFor();
        expect(new URL(page.url()).searchParams.get("cv")).toBe("month");
        expect(new URL(page.url()).searchParams.get("cd")).toBe(day);
        await page
          .locator(".k2b-calendar-header")
          .getByRole("button", { name: /Month$/ })
          .waitFor();
        expect(await rememberedCalendarView(page)).toBe("month");
        steer.weekUnavailable = false;
        await toast.getByRole("button", { name: "Try again", exact: true }).click();
        await page.waitForURL(/cv=week/);
        expect(new URL(page.url()).searchParams.get("cd")).toBe(day);
        await page.locator(".k2b-calendar-header").getByRole("button", { name: /Week$/ }).waitFor();
        await toast.waitFor({ state: "detached" });
        expect(await rememberedCalendarView(page)).toBe("week");
      } finally {
        steer.weekUnavailable = false;
        await page.context().close();
      }
    }, 60_000);

  test("every view keeps the filter bar inside its own header; light screenshots of each on a desktop and a phone", async () => {
    for (const [name, view, locale, href] of [
      ["desktop-1440-de", desktop, "de", monthHref()],
      ["phone-390-de", phone, "de", monthHref()],
      ["desktop-1440-en", desktop, "en", monthHref()],
      ["laptop-1100-de", { width: 1100, height: 800, touch: false }, "de", monthHref()],
      ["tablet-900-de", { width: 900, height: 900, touch: false }, "de", monthHref()],
      ["desktop-1440-de-week", desktop, "de", monthHref("2026-10-09", "week")],
      ["desktop-1440-de-day", desktop, "de", monthHref("2026-10-09", "day")],
      ["phone-390-de-week", phone, "de", monthHref("2026-10-09", "week")],
    ] as const) {
      const page = await open(view, { locale, href, scale: 2 });
      try {
        const bar = await box(page, '[data-k2-part="FilterBar"]');
        const header = await box(page, ".k2b-calendar-header");
        expect({
          name,
          ...(await filterBarLines(page)),
          inside: bar.y >= header.y && bar.y + bar.height <= header.y + header.height,
          sideways: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        }).toEqual({ name, oneRowOrEndBelow: true, endBesideWhenRoom: true, inside: true, sideways: 0 });
        await shoot(page, name);
        if (!href.includes("cv=month") || view === phone) continue;
        // The torn end of the setup bar, where it leaves its first week row.
        const first = (await bars(page, "Setup1"))[0]!;
        await page.screenshot({
          path: join(shots, `${name}-torn-end.png`),
          clip: { x: Math.max(0, first.right - 120), y: first.top - 12, width: 132, height: first.bottom - first.top + 24 },
        });
      } finally {
        await page.context().close();
      }
    }
  }, 120_000);
});
