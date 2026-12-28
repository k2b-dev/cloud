import { describe, expect, test } from "bun:test";
import type { Locator, Page } from "playwright";
import { browserName, hoverInPlace, settled } from "../../../../../../../../../packages/ui/test/browser";
import {
  chooseColor,
  colorMenu,
  desktop,
  hydrated,
  layout,
  looks,
  open,
  openMenu,
  phone,
  settledLayout,
  shoot,
  viewRequests,
} from "./calendar-colors.browser-fixture";
import { calendarPersonColor } from "./colors";

// The colour choice: what it colours, that it moves nothing, and that it stays readable.
describe(`Spaces calendar colors in ${browserName}`, () => {
  test("desktop month: tag colors, task markers, flags, and dots; another color moves nothing and survives a reload", async () => {
    const page = await open(desktop, { locale: "en", view: "month" });
    try {
      await shoot(page, "01-month-by-tag");
      const before = await layout(page);
      // The colour choice shows its colour in words (mockup v7: "Tags ▾"), at the width of its widest word; its name
      // says what it chooses, so a screen reader can distinguish it from the day view.
      expect(await page.getByRole("button", { name: "Tags (Color by)", exact: true }).count()).toBe(1);
      const tagged = await looks(page);
      // Events and tasks take their first tag's color; untagged items their status color, then neutral gray.
      expect(tagged.Item03).toMatchObject({ accent: "#0ea5e9", marker: false, dots: 1 });
      expect(tagged.Item08).toMatchObject({ accent: "#22c55e", dots: 2 });
      expect(tagged.Item04).toMatchObject({ accent: "#ec4899", marker: true, flag: true, fill: "rgba(0, 0, 0, 0)" });
      expect(tagged.Item07).toMatchObject({ accent: "#6b7280", marker: true, flag: false });
      expect(tagged.Item10).toMatchObject({ accent: "#f59e0b", flag: true });
      expect(tagged.Item03!.fill).not.toBe("rgba(0, 0, 0, 0)");
      // A task is a marker on the plain surface; hovering it tints it and moves nothing.
      await hoverInPlace(page.locator('[data-space-item-id="Item05"]'));
      await settled(page);
      expect((await looks(page)).Item05!.fill).not.toBe("rgba(0, 0, 0, 0)");
      expect(await layout(page)).toEqual(before);
      await page.mouse.move(0, 0);

      // The choice is one menu at the end of the filter bar, so the bar keeps its row.
      await colorMenu(page).click();
      expect(await page.getByRole("menuitemradio", { name: "Tags" }).getAttribute("aria-checked")).toBe("true");
      expect(await openMenu(page)).toEqual({ scrolls: false, choices: 4, wrapped: 0, resets: 0 });
      await shoot(page, "07-color-menu");
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      await chooseColor(page, "Person");
      await page.waitForURL(/ccolor=person/);
      const byPerson = await looks(page);
      expect(byPerson.Item01!.accent).not.toBe(tagged.Item01!.accent);
      expect(byPerson.Item08!.dots).toBe(1);
      expect(byPerson.Item07!.accent).toBe("#a1a1aa");
      expect(await layout(page)).toEqual(before);
      expect(viewRequests).toEqual([]);
      await shoot(page, "03-month-by-person");
      // Another color is no filter: the menu keeps its size and offers no Reset, and the bar shows no Reset either.
      await colorMenu(page).click();
      expect(await openMenu(page)).toEqual({ scrolls: false, choices: 4, wrapped: 0, resets: 0 });
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      expect(
        await page
          .locator('[data-k2-part="FilterBar"]')
          .getByRole("button", { name: /^(Reset|Zurücksetzen)$/ })
          .count(),
      ).toBe(0);

      await chooseColor(page, "Status");
      await page.waitForURL(/ccolor=status/);
      expect((await looks(page)).Item04!.accent).toBe("#6b7280");
      expect(await layout(page)).toEqual(before);
      await shoot(page, "02-month-by-status");

      await page.reload();
      await hydrated(page);
      expect((await looks(page)).Item04!.accent).toBe("#6b7280");
      expect(await layout(page)).toEqual(before);

      await chooseColor(page, "Priority");
      await page.waitForURL(/ccolor=priority/);
      expect((await looks(page)).Item04!.accent).toBe("#ef4444");
      await shoot(page, "04-month-by-priority");
      // Picking Tag again returns to the default URL.
      await chooseColor(page, "Tags");
      await page.waitForURL((url) => !url.searchParams.has("ccolor"));
      expect(await looks(page)).toEqual(tagged);
      expect(viewRequests).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop month from the saved view with a filter and an open item: another color keeps the item and loads nothing", async () => {
    // Without a view override the page's base URL names no view, while the calendar's own links always name it and
    // write the filters after it; both describe the same calendar data.
    const page = await open(desktop, { locale: "en", view: "month", search: "?cv=month&cd=2026-10-12&cassigned=assigned&item=Item03" });
    try {
      // The open item's detail stands beside the calendar; the place it leaves the calendar is the one to keep.
      await page.locator(".k2-pane[data-detail]").waitFor();
      await settled(page);
      const before = await layout(page);
      expect(await page.locator('[data-space-item-id="Item03"]').getAttribute("data-selected")).toBe("true");
      await chooseColor(page, "Person");
      await page.waitForURL(/ccolor=person/);
      const url = new URL(page.url());
      expect(url.searchParams.get("item")).toBe("Item03");
      expect(url.searchParams.get("cassigned")).toBe("assigned");
      expect((await looks(page)).Item03!.accent).toBe(calendarPersonColor("Kim Example"));
      expect(await page.locator('[data-space-item-id="Item03"]').getAttribute("data-selected")).toBe("true");
      expect(await layout(page)).toEqual(before);
      expect(viewRequests).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop week in German: the all-day markers and timed events keep their places for every color", async () => {
    const page = await open(desktop, { locale: "de", view: "week" });
    try {
      const before = await settledLayout(page);
      await shoot(page, "05-week-by-tag");
      for (const label of ["Priorität", "Person", "Status"]) {
        await chooseColor(page, label);
        expect(await layout(page)).toEqual(before);
      }
      expect(viewRequests).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("phone month: the compact month's dots take the colour choice, and another colour moves nothing", async () => {
    // The approved mockup v7 ("Phone"): a compact month with dots in the entries' colours stands in for the grid.
    const dots = (page: Page) =>
      page
        .locator(".sp-cal-phone .sp-cal-dts > i:not(.sp-cal-more)")
        .evaluateAll((items) => items.map((item) => (item as HTMLElement).style.getPropertyValue("--sp-c")));
    const page = await open(phone, { locale: "de", view: "month" });
    let tagged: string[] = [];
    let place: Awaited<ReturnType<Locator["boundingBox"]>> = null;
    try {
      await shoot(page, "06-phone-month-by-tag");
      tagged = await dots(page);
      expect(tagged.length).toBeGreaterThan(0);
      place = await page.locator(".sp-cal-phone").boundingBox();
    } finally {
      await page.context().close();
    }
    const person = await open(phone, { locale: "de", view: "month", colorBy: "person" });
    try {
      await shoot(person, "08-phone-month-by-person");
      expect(await dots(person)).not.toEqual(tagged);
      expect(await person.locator(".sp-cal-phone").boundingBox()).toEqual(place);
      expect(viewRequests).toEqual([]);
    } finally {
      await person.context().close();
    }
  }, 60_000);

  test("an old link to the removed timeline opens the month view of its day, with the four views in its menu", async () => {
    const page = await open(desktop, { locale: "en", view: "month", search: "?view=calendar&cv=timeline&cd=2026-10-12" });
    try {
      // The four views are the page's view menu ("Month ▾", mockup v7), with the month chosen.
      await page.locator(".k2b-calendar-header").getByRole("button", { name: "Month", exact: true }).click();
      const views = await page
        .getByRole("menu")
        .locator("[role='menuitemradio']")
        .evaluateAll((items) => items.map((item) => [item.textContent?.trim(), item.getAttribute("aria-checked")]));
      expect(views).toEqual([
        ["Day", "false"],
        ["Week", "false"],
        ["Month", "true"],
        ["Year", "false"],
      ]);
      await page.keyboard.press("Escape");
      expect(await page.locator('[data-space-item-id="Item03"]').count()).toBe(1);
      // The page's live regions for announcements (the SDK's and v2's own) are always there and say nothing; no other alert shows.
      expect(await page.locator("[role='alert']:not([data-ui-sdk-announcer], [data-k2-news])").allTextContents()).toEqual([]);
      expect(viewRequests).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  for (const theme of ["light", "dark"] as const) {
    test(`${theme} theme keeps every dot 3:1 against what it sits on, by tag and by person, on desktop and phone`, async () => {
      const weak: unknown[] = [];
      let marks = 0;
      for (const [view, colorBy] of [
        [desktop, "tag"],
        [desktop, "person"],
        [phone, "tag"],
        [phone, "person"],
      ] as const) {
        const page = await open(view, { locale: "en", view: "month", colorBy }, theme);
        try {
          const found = await page.evaluate(() => {
            // Resolve a computed color to sRGB channels through a 1x1 canvas, whatever syntax the engine returns.
            const canvas = window.document.createElement("canvas").getContext("2d")!;
            const channels = (color: string) => {
              canvas.clearRect(0, 0, 1, 1);
              canvas.fillStyle = color;
              canvas.fillRect(0, 0, 1, 1);
              return Array.from(canvas.getImageData(0, 0, 1, 1).data);
            };
            const luminance = (rgb: number[]) => {
              const [r, g, b] = rgb.map((value) => {
                const channel = value / 255;
                return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
            };
            /** The first opaque background behind an element: what its mark is seen against. */
            const behind = (element: HTMLElement) => {
              for (let node = element.parentElement; node; node = node.parentElement) {
                const rgba = channels(getComputedStyle(node).backgroundColor);
                if (rgba[3] === 255) return rgba.slice(0, 3);
              }
              return channels(getComputedStyle(window.document.documentElement).backgroundColor).slice(0, 3);
            };
            const dots = window.document.querySelectorAll<HTMLElement>(
              "[data-spaces-calendar-dots] > span, .sp-cal-dts > i:not(.sp-cal-more), .k2b-calendar-dot, .k2b-calendar-year__indicator:not([data-today]), .sp-cal-rg:not([data-on])",
            );
            // a task's ring draws its color as its edge, a dot as its fill
            const markOf = (mark: HTMLElement) =>
              mark.classList.contains("sp-cal-rg") ? getComputedStyle(mark).borderTopColor : getComputedStyle(mark).backgroundColor;
            return Array.from(dots)
              .filter((dot) => dot.getClientRects().length > 0)
              .map((dot) => {
                const [light, dark] = [luminance(channels(markOf(dot)).slice(0, 3)), luminance(behind(dot))].sort((a, b) => b - a);
                return { dot: markOf(dot), ratio: Math.round(((light! + 0.05) / (dark! + 0.05)) * 100) / 100 };
              });
          });
          marks += found.length;
          weak.push(...found.filter((entry) => entry.ratio < 3).map((entry) => ({ view: view.width, colorBy, ...entry })));
        } finally {
          await page.context().close();
        }
      }
      expect(marks).toBeGreaterThan(0);
      expect(weak).toEqual([]);
    }, 90_000);
  }

  test("dark theme keeps the title text readable on every tinted fill", async () => {
    const page = await open(desktop, { locale: "en", view: "month" }, "dark");
    try {
      const readable = await page.evaluate(() => {
        // Resolve a computed color to sRGB channels through a 1x1 canvas, whatever syntax the engine returns.
        const canvas = window.document.createElement("canvas").getContext("2d")!;
        const channels = (color: string) => {
          canvas.clearRect(0, 0, 1, 1);
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
          return Array.from(canvas.getImageData(0, 0, 1, 1).data.slice(0, 3));
        };
        const luminance = (rgb: number[]) => {
          const [r, g, b] = rgb.map((value) => {
            const channel = value / 255;
            return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        return Array.from(window.document.querySelectorAll<HTMLElement>("[data-calendar-event]:not([data-display='marker'])")).map(
          (chip) => {
            const [light, dark] = [
              luminance(channels(getComputedStyle(chip).color)),
              luminance(channels(getComputedStyle(chip).backgroundColor)),
            ].sort((a, b) => b - a);
            return { title: chip.getAttribute("aria-label"), readable: (light! + 0.05) / (dark! + 0.05) >= 4.5 };
          },
        );
      });
      expect(readable.length).toBeGreaterThan(0);
      expect(readable.filter((entry) => !entry.readable)).toEqual([]);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
