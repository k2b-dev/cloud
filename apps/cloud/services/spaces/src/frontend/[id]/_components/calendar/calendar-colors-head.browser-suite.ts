import { describe, expect, test } from "bun:test";
import { browserName, settled } from "../../../../../../../../../packages/ui/test/browser";
import { desktop, open, phone, shoot } from "./calendar-colors.browser-fixture";

// The calendar head: week number, view and colour choice, filter and shortcuts.
describe(`Spaces calendar colors in ${browserName}`, () => {
  for (const width of [1024, 1280, 1440])
    for (const locale of ["en", "de"] as const)
      test(`${width} ${locale}: the live week number is stable across the longest year-boundary title with a filter`, async () => {
        const page = await open(
          { ...desktop, width },
          { locale, view: "week", search: "?view=calendar&cv=week&cd=2026-12-28&cpriority=high" },
        );
        try {
          const head = page.locator(".k2b-calendar-header");
          const badge = head.locator(".sp-cal-week-label");
          const corner = page.locator(".k2b-calendar-week__corner");
          const prefix = locale === "de" ? "KW" : "W";
          await page.waitForFunction(
            () =>
              document.querySelector(".sp-cal-week-label")?.textContent ===
              document.querySelector(".k2b-calendar-week__corner")?.textContent,
          );
          expect(await badge.textContent()).toBe(`${prefix} 53`);
          const before = (await badge.boundingBox())!.x;
          const header = (await head.boundingBox())!;
          const group = (await head.locator(".sp-cal-group").boundingBox())!;
          expect(group.height).toBeLessThanOrEqual(52);
          const title = (await head.locator(".k2b-calendar-header__title").boundingBox())!;
          expect(title.width).toBeGreaterThan(0);
          expect(title.x + title.width).toBeLessThanOrEqual(before);
          const overflow = await head.locator("button:visible, .k2-stmt:visible, .sp-cal-exc:visible").evaluateAll((elements) =>
            elements.flatMap((element) => {
              const rect = element.getBoundingClientRect();
              const row = element.closest("header")!.getBoundingClientRect();
              return rect.left < row.left - 1 || rect.right > row.right + 1
                ? [[element.className, rect.left, rect.right, row.left, row.right]]
                : [];
            }),
          );
          expect(overflow).toEqual([]);
          if (width === 1024) {
            const active = head.getByRole("button", { name: "Filter", exact: true });
            expect(await active.locator("..").getAttribute("data-active")).toBe("");
          }
          expect(group.x + group.width).toBeLessThanOrEqual(header.x + header.width);
          await head.locator(".k2b-calendar-header__nav-button").last().click();
          await page.waitForFunction((label) => document.querySelector(".k2b-calendar-week__corner")?.textContent === label, `${prefix} 1`);
          expect(await badge.textContent()).toBe(await corner.textContent());
          expect(Math.abs((await badge.boundingBox())!.x - before)).toBeLessThanOrEqual(1);
        } finally {
          await page.context().close();
        }
      }, 60_000);

  test("Sunday-first: the head follows the first visible day rather than the focus day's week start", async () => {
    const page = await open(
      { ...desktop, width: 1440 },
      { locale: "de", view: "week", search: "?view=calendar&cv=week&cd=2026-12-28&testWeekStarts=sun" },
    );
    try {
      await settled(page);
      const scroll = page.locator(".k2b-calendar-week__scroll");
      await scroll.evaluate((element) => {
        const column = element.querySelector<HTMLElement>("[data-calendar-column]")!;
        element.scrollLeft += column.getBoundingClientRect().width;
      });
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-week__corner")?.textContent === "KW 53");
      expect(await page.locator(".sp-cal-week-label").textContent()).toBe("KW 53");
      await page.waitForURL(/cd=2026-12-28/);
      expect(await page.locator(".sp-cal-week-label").textContent()).toBe(await page.locator(".k2b-calendar-week__corner").textContent());
    } finally {
      await page.context().close();
    }
  }, 60_000);

  for (const locale of ["en", "de"] as const)
    test(`${locale}: calendar shortcuts live in the page menu and return focus there`, async () => {
      const page = await open({ ...desktop, width: 1440 }, { locale, view: "week" });
      try {
        const label = locale === "de" ? "Tastenkürzel" : "Keyboard shortcuts";
        expect(await page.locator(".k2b-calendar-header").getByRole("button", { name: label, exact: true }).count()).toBe(0);
        const menu = page.getByRole("button", { name: locale === "de" ? "Space-Menü" : "Space menu", exact: true });
        await menu.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menuitem", { name: label, exact: true }).click();
        await page.getByRole("dialog", { name: label, exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: label, exact: true }).waitFor({ state: "hidden" });
        expect(await menu.evaluate((button) => button === document.activeElement)).toBe(true);
        await page.keyboard.press("Shift+?");
        await page.getByRole("dialog", { name: label, exact: true }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("dialog", { name: label, exact: true }).waitFor({ state: "hidden" });
        expect(await menu.evaluate((button) => button === document.activeElement)).toBe(true);
      } finally {
        await page.context().close();
      }
    }, 60_000);

  test("a narrow pane keeps the period and three icon buttons visible with a full-width desktop outside it", async () => {
    const page = await open(desktop, { locale: "de", view: "month" });
    try {
      const host = page.locator(".sp-cal");
      const head = host.locator(".k2b-calendar-header");
      const view = head.locator(".sp-cal-view button");
      const color = head.locator(".sp-cal-color button");
      const filter = head.getByRole("button", { name: "Filter", exact: true });
      await view.focus();
      for (const width of [440, 390, 320]) {
        await host.evaluate((element, width) => {
          element.style.width = width + "px";
        }, width);
        await settled(page);
        await shoot(page, "toolbar-" + width);
        for (const action of [view, color, filter]) {
          expect(await action.getAttribute("data-icon-only")).toBe("");
          expect((await action.innerText()).trim()).toBe("");
        }
        expect(await view.getAttribute("aria-label")).toBe("Kalenderansicht: Monat");
        expect(await color.getAttribute("aria-label")).toBe("Tags (Farbe nach)");
        expect(await filter.locator('.ti-filter, [data-icon="filter"]').count()).toBe(1);
        const layout = await head.evaluate((header) => {
          const row = header.getBoundingClientRect();
          const boxes = Array.from(header.querySelectorAll("a, button"))
            .map((element) => element.getBoundingClientRect())
            .filter((box) => box.width > 0)
            .sort((a, b) => a.left - b.left);
          return {
            visible: boxes.length,
            titleFits: Array.from(header.querySelectorAll(".k2b-calendar-header__zoom")).some((e) => e.scrollWidth <= e.clientWidth),
            overflow: boxes.filter((box) => box.left < row.left - 1 || box.right > row.right + 1).map((box) => box.left),
            overlaps: boxes
              .filter((box, i) =>
                boxes.slice(0, i).some((other) => other.right > box.left + 1 && other.bottom > box.top + 1 && other.top < box.bottom - 1),
              )
              .map((box) => box.left),
          };
        });
        expect(layout.visible).toBe(8);
        expect(layout.overflow).toEqual([]);
        expect(layout.overlaps).toEqual([]);
        expect(layout.titleFits).toBe(true);
        await head.getByRole("link", { name: "3 überfällig" }).waitFor({ state: "visible" });
        expect(await view.evaluate((button) => button === document.activeElement)).toBe(true);
      }
      await filter.click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await host.evaluate((element) => element.style.removeProperty("width"));
      await settled(page);
      expect(await view.innerText()).toContain("Monat");
      expect(await color.innerText()).toContain("Tags");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("phone: Filter is a named icon button and follows view and colour in Tab order", async () => {
    const page = await open(phone, { locale: "de", view: "week", search: "?view=calendar&cv=week&cd=2026-10-12&cpriority=high" });
    try {
      const head = page.locator(".k2b-calendar-header");
      const filter = head.getByRole("button", { name: "Filter", exact: true });
      expect(await filter.getAttribute("data-icon-only")).toBe("");
      expect((await filter.innerText()).trim()).toBe("");
      expect(await filter.locator("..").getAttribute("data-active")).toBe("");
      await filter.locator("..").locator("span[aria-hidden=true]").waitFor({ state: "visible" });
      expect(await filter.locator('.ti-filter, [data-icon="filter"]').count()).toBe(1);
      const view = head.locator(".sp-cal-view button");
      const color = head.getByRole("button", { name: "Tags (Farbe nach)", exact: true });
      expect(await view.getAttribute("data-icon-only")).toBe("");
      expect(await color.getAttribute("data-icon-only")).toBe("");
      await view.focus();
      await page.keyboard.press("Tab");
      expect(await color.evaluate((button) => button === document.activeElement)).toBe(true);
      await page.keyboard.press("Tab");
      expect(await filter.evaluate((button) => button === document.activeElement)).toBe(true);
      const viewBox = (await view.boundingBox())!;
      const filterBox = (await filter.boundingBox())!;
      expect(viewBox.x + viewBox.width).toBeLessThanOrEqual(filterBox.x);
      await filter.click();
      await page.getByRole("dialog").waitFor();
    } finally {
      await page.context().close();
    }
  }, 60_000);

  for (const locale of ["en", "de"] as const)
    test(`${locale} day: the day view and colouring by tags have distinct names`, async () => {
      const page = await open(
        { ...desktop, width: 1440 },
        {
          locale,
          view: "week",
          search: "?view=calendar&cv=day&cd=2026-10-12",
        },
      );
      try {
        const head = page.locator(".k2b-calendar-header");
        expect(await head.getByRole("button", { name: locale === "de" ? "Tag" : "Day", exact: true }).count()).toBe(1);
        const colour = head.getByRole("button", { name: locale === "de" ? "Tags (Farbe nach)" : "Tags (Color by)", exact: true });
        await colour.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menuitemradio", { name: "Tags", exact: true }).waitFor();
        await page.keyboard.press("Escape");
        expect(await colour.evaluate((button) => button === document.activeElement)).toBe(true);
      } finally {
        await page.context().close();
      }
    }, 60_000);

  for (const width of [1440, 390])
    for (const view of ["week", "month"] as const)
      for (const locale of ["en", "de"] as const)
        test(`${width} ${locale} ${view}: the calendar head has one view choice, distinct colour choice and overdue link`, async () => {
          const page = await open({ width, height: width === 390 ? 844 : 900, touch: width === 390 }, { locale, view });
          try {
            await settled(page);
            const head = page.locator(".k2b-calendar-header");
            const label = locale === "de" ? (view === "week" ? "Woche" : "Monat") : view === "week" ? "Week" : "Month";
            const views = head.locator(".sp-cal-view").getByRole("button");
            expect(await head.locator(".sp-cal-view button").count()).toBe(1);
            expect(await views.count()).toBe(1);
            if (width === 390) {
              expect(await views.getAttribute("aria-label")).toContain(label);
              expect(await head.locator(".sp-cal-color button").getAttribute("aria-label")).toContain(
                locale === "de" ? "Farbe nach" : "Color by",
              );
            } else expect(await views.textContent()).toContain(label);
            expect(await head.getByRole("button", { name: locale === "de" ? "Tag" : "Day", exact: true }).count()).toBe(0);
            const overdue = page.locator(width === 390 ? ".sp-cal-excl" : ".sp-cal-exc");
            await overdue.waitFor({ state: "visible" });
            expect(await overdue.textContent()).toContain(locale === "de" ? "3 überfällig" : "3 overdue");
            const target = new URL((await overdue.getAttribute("href"))!, page.url());
            expect(target.searchParams.get("view")).toBe("list");
            expect(target.searchParams.get("deadline")).toBe("overdue");
            if (width === 1440) {
              const group = await head.locator(".sp-cal-group").boundingBox();
              const header = await head.boundingBox();
              expect(group && header).toBeTruthy();
              expect(group!.width).toBeLessThanOrEqual(510);
              expect(header!.x + header!.width - group!.x - group!.width).toBeLessThanOrEqual(64);
              expect(await head.locator(".sp-cal-group").evaluate((element) => getComputedStyle(element).gap)).toBe("8px");
              const week = head.locator(".sp-cal-week-label");
              expect(await week.count()).toBe(view === "week" ? 1 : 0);
              if (view === "week") {
                expect(await week.textContent()).toBe(await page.locator(".k2b-calendar-week__corner").textContent());
                expect(await week.textContent()).toBe(locale === "de" ? "KW 42" : "W 42");
              }
              expect(
                await head.getByRole("button", { name: locale === "de" ? "Tastenkürzel" : "Keyboard shortcuts", exact: true }).count(),
              ).toBe(0);
              const colour = head.getByRole("button", { name: locale === "de" ? "Tags (Farbe nach)" : "Tags (Color by)", exact: true });
              await colour.waitFor({ state: "visible" });
              const count = head.locator('[data-slot="end"] > span:first-child');
              await count.waitFor({ state: "visible" });
              expect(await count.textContent()).toMatch(locale === "de" ? /\d+ Einträge/ : /\d+ entries/);
              const boxes = await head
                .locator(
                  '.sp-cal-exc, [data-slot="statements"] > span button:visible, [data-slot="end"] > span:first-child, .sp-cal-view, .sp-cal-color',
                )
                .evaluateAll((all) =>
                  all.map((element) => {
                    const r = element.getBoundingClientRect();
                    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
                  }),
                );
              expect(boxes.length).toBe(5);
              expect(boxes.every((box) => box.right <= width && box.right > box.left)).toBe(true);
              expect(Math.max(...boxes.map((box) => box.top)) < Math.min(...boxes.map((box) => box.bottom))).toBe(true);
              expect(boxes.map((box) => box.left)).toEqual(boxes.map((box) => box.left).toSorted((a, b) => a - b));
            } else {
              const tabs = page.getByRole("navigation", { name: locale === "de" ? "Ansichten" : "Views", exact: true });
              const labels = await tabs.getByRole("link").allTextContents();
              expect(labels.map((label) => label.trim())).toEqual(
                locale === "de" ? ["Liste", "Tabelle", "Kanban", "Kalender"] : ["List", "Table", "Kanban", "Calendar"],
              );
              expect(await tabs.getByRole("button").count()).toBe(0);
            }
          } finally {
            await page.context().close();
          }
        }, 60_000);
});
