import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { heights } from "./tokens";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-filter-bar-period.server").render;
beforeAll(async () => {
  const server = await bundleV2Entry("v2-filter-bar-period.server.tsx", "ssr");
  ({ render } = await import(`data:text/javascript;base64,${Buffer.from(server).toString("base64")}`));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-filter-bar-period.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const panel = (page: Page) => page.locator(".k2-pop.k2-period-pop");
const pill = (page: Page) => page.locator(".k2-stmt-b").first();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const option = (page: Page, name: string) => page.getByRole("option", { name, exact: true });
const day = (page: Page, date: string) => panel(page).locator(`[data-day="${date}"]`);
const input = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
const focused = (locator: Locator) => locator.evaluate((node) => node === document.activeElement);
const param = (page: Page, name = "invoice") => new URL(page.url()).searchParams.get(name);
const closed = (page: Page) => panel(page).waitFor({ state: "detached" });

async function fixture(path: string, width: number, run: (page: Page) => Promise<void>, theme = "light") {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    hasTouch: width < 1024,
    isMobile: width < 1024,
    reducedMotion: "reduce",
    timezoneId: "America/Los_Angeles",
  });
  const errors = pageErrors(page);
  page.setDefaultTimeout(3000);
  try {
    await page.route("https://filters.test/**", (route) => {
      const url = new URL(route.request().url());
      const { script, html } = render(url.search, url.pathname);
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de-DE"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">${script}
        <style>${css} body { margin: 0; } .ti { display: inline-block; width: 1em; height: 1em; }</style></head>
        <body class="k2-ui" data-theme="${theme}"><div id="root">${html}</div></body></html>`,
      });
    });
    await page.goto(`https://filters.test${path}`);
    const labels = () =>
      page
        .locator(".k2-stmt-b, .k2-th-filter")
        .evaluateAll((buttons) =>
          buttons.map((button) => [button.textContent, button.getAttribute("aria-label"), button.hasAttribute("data-active")]),
        );
    const first = await labels();
    expect(await panel(page).count()).toBe(0);
    await page.addScriptTag({ content: client });
    await page.locator("#root[data-hydrated]").waitFor();
    await settled(page);
    expect(await labels()).toEqual(first);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

test(
  "the list keeps preset codes, commits one history entry per Apply and restores the statement on Back and reload",
  () =>
    fixture("/?invoice=never&other=keep#list", 1440, async (page) => {
      const visits = await page.evaluate(() => history.length);
      expect(await pill(page).textContent()).toBe("Rechnungsdatum Nie");
      await pill(page).press("Enter");
      await page.getByRole("dialog", { name: "Rechnungsdatum wählen" }).waitFor();
      expect(await focused(option(page, "Nie"))).toBe(true);
      expect(await panel(page).getAttribute("data-presentation")).toBe("popover");
      expect(await panel(page).getByRole("grid").count()).toBe(2);
      expect((await button(page, "Übernehmen").boundingBox())?.height).toBe(heights.control);
      expect((await button(page, "Vorheriger Monat").boundingBox())?.height).toBe(heights.dense);
      await option(page, "Abrechnung").click();
      expect(await input(page, "Von").inputValue()).toBe("15.12.2026");
      expect(await input(page, "Bis").inputValue()).toBe("20.12.2026");
      expect(param(page)).toBe("never");
      await button(page, "Übernehmen").click();
      await closed(page);
      expect(param(page)).toBe("billing");
      expect(param(page, "other")).toBe("keep");
      expect(new URL(page.url()).hash).toBe("#list");
      expect(await focused(pill(page))).toBe(true);
      expect(await pill(page).textContent()).toBe("Rechnungsdatum Abrechnung");
      await pill(page).click();
      await option(page, "Dieser Monat").press("Enter");
      await closed(page);
      expect(param(page)).toBe("this-month");
      expect(await page.evaluate(() => history.length)).toBe(visits + 2);
      await page.goBack();
      await button(page, "Filter Rechnungsdatum Abrechnung bearbeiten").waitFor();
      await pill(page).click();
      await option(page, "Nie").dblclick();
      await closed(page);
      expect(param(page)).toBe("never");
      await page.reload();
      expect(await pill(page).textContent()).toBe("Rechnungsdatum Nie");
    }),
  20_000,
);

test(
  "a range focuses its day, month navigation takes the first Escape, the second discards the draft",
  () =>
    fixture(
      "/?invoice=2026-11-11..2026-12-11",
      1440,
      async (page) => {
        expect(await pill(page).textContent()).toBe("Rechnungsdatum 11. Nov. – 11. Dez.");
        await pill(page).press("Enter");
        await panel(page).waitFor();
        expect(await focused(day(page, "2026-11-11"))).toBe(true);
        await button(page, "November 2026").click();
        await button(page, "Vorjahr, 2025").click();
        await page.getByRole("gridcell", { name: "Mai 2025" }).press("Enter");
        expect(await panel(page).locator("[data-month-heading]").allTextContents()).toEqual(["Mai 2025", "Juni 2025"]);
        await day(page, "2025-05-01").click();
        await button(page, "Mai 2025").click();
        await page.keyboard.press("Escape");
        expect(await focused(button(page, "Mai 2025"))).toBe(true);
        expect(await input(page, "Von").inputValue()).toBe("01.05.2025");
        await page.keyboard.press("Escape");
        await closed(page);
        expect(await focused(pill(page))).toBe(true);
        expect(param(page)).toBe("2026-11-11..2026-12-11");
      },
      "dark",
    ),
  15_000,
);

test(
  "both open ends round-trip through the address, removal hands focus back to Filter",
  () =>
    fixture("/?invoice=2020-01-01..", 1440, async (page) => {
      expect(await pill(page).textContent()).toBe("Rechnungsdatum ab 1. Jan. 2020");
      await pill(page).click();
      await day(page, "2020-01-12").click();
      await button(page, "Von leeren, Anfang offen").click();
      expect(param(page)).toBe("2020-01-01..");
      await button(page, "Übernehmen").click();
      await closed(page);
      expect(param(page)).toBe("..2020-01-12");
      expect(await pill(page).textContent()).toBe("Rechnungsdatum bis 12. Jan. 2020");
      await pill(page).click();
      await day(page, "2020-01-05").click();
      await button(page, "Bis leeren, Ende offen").click();
      await button(page, "Übernehmen").click();
      await closed(page);
      expect(param(page)).toBe("2020-01-05..");
      await pill(page).click();
      await button(page, "Entfernen").click();
      await closed(page);
      expect(param(page)).toBeNull();
      expect(await pill(page).count()).toBe(0);
      expect(await focused(button(page, "Filter"))).toBe(true);
    }),
  15_000,
);

test(
  "adding a date without presets opens on a day and cancelling removes the empty statement",
  () =>
    fixture("/search?q=oak", 1440, async (page) => {
      const add = page.locator(".k2-fbar-add button");
      await add.click();
      await page.getByRole("menuitem", { name: "Lieferung" }).click();
      await panel(page).waitFor();
      expect(await focused(day(page, "2026-12-20"))).toBe(true);
      expect(await panel(page).getByRole("listbox").count()).toBe(0);
      expect(await button(page, "Entfernen").count()).toBe(0);
      await day(page, "2026-12-10").click();
      expect(await button(page, "Übernehmen").isDisabled()).toBe(true);
      await day(page, "2026-12-14").click();
      expect(await button(page, "Übernehmen").isEnabled()).toBe(true);
      await page.keyboard.press("Escape");
      await closed(page);
      expect(param(page, "delivered")).toBeNull();
      expect(param(page, "q")).toBe("oak");
      expect(await pill(page).count()).toBe(0);
      expect(await focused(add)).toBe(true);
    }),
  15_000,
);

test(
  "maxDays requires two allowed days, counts inclusively and removal restores a required default",
  () =>
    fixture("/?posted=2026-12-02..2026-12-06", 1440, async (page) => {
      await pill(page).click();
      await day(page, "2026-12-01").click();
      expect(await button(page, "Übernehmen").isDisabled()).toBe(true);
      expect(await panel(page).locator(".k2-period-bound button").count()).toBe(0);
      expect(await day(page, "2026-12-08").getAttribute("aria-disabled")).toBe("true");
      await input(page, "Bis").fill("21.12.2026");
      expect(await panel(page).getByRole("status").textContent()).toContain("Spätestens 20.12.2026");
      await input(page, "Bis").fill("08.12.2026");
      expect(await panel(page).getByRole("status").textContent()).toContain("Höchstens 7 Tage");
      expect(await button(page, "Übernehmen").isDisabled()).toBe(true);
      expect(param(page, "posted")).toBe("2026-12-02..2026-12-06");
      await input(page, "Bis").fill("07.12.2026");
      await button(page, "Übernehmen").click();
      await closed(page);
      expect(param(page, "posted")).toBe("2026-12-01..2026-12-07");
      await pill(page).click();
      await button(page, "Entfernen").click();
      await closed(page);
      expect(param(page, "posted")).toBeNull();
      expect(await pill(page).count()).toBe(0);
      await button(page, "Filter").click();
      await page.getByRole("menuitem", { name: /Buchung/ }).click();
      await panel(page).waitFor();
      expect(await option(page, "Heute").getAttribute("aria-selected")).toBe("true");
      expect(await button(page, "Entfernen").count()).toBe(0);
      await button(page, "Abbrechen").click();
      await closed(page);
      expect(await pill(page).count()).toBe(0);
    }),
  15_000,
);

test(
  "a narrow desktop pane opens two months from the view dialog even when the field has no statement",
  () =>
    fixture("/search?q=oak", 1440, async (page) => {
      await page.locator("#root").evaluate((root) => {
        root.style.width = "480px";
      });
      const filter = page.locator(".k2-fbar-fold button");
      await filter.click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /^Rechnungsdatum/ })
        .click();
      await panel(page).waitFor();
      await settled(page);
      expect(await page.getByRole("dialog").count()).toBe(1);
      expect(await panel(page).getByRole("grid").count()).toBe(2);
      expect(
        await panel(page).evaluate((el) => {
          const box = el.getBoundingClientRect();
          return box.width > 480 && box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth;
        }),
      ).toBe(true);
      await option(page, "Abrechnung").click();
      await button(page, "Übernehmen").click();
      await closed(page);
      expect(param(page)).toBe("billing");
      expect(param(page, "q")).toBe("oak");
      expect(await focused(filter)).toBe(true);
    }),
  15_000,
);

test(
  "phone: the first period replaces the empty bar's filter button and takes focus",
  () =>
    fixture("/", 390, async (page) => {
      await button(page, "Filter").tap();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /^Rechnungsdatum/ })
        .tap();
      await panel(page).waitFor();
      await settled(page);
      await option(page, "Abrechnung").tap();
      await button(page, "Übernehmen").tap();
      await closed(page);
      await settled(page);
      expect(param(page)).toBe("billing");
      expect(await focused(pill(page))).toBe(true);
    }),
  15_000,
);

for (const below of [false, true])
  test(
    `phone: a single sheet from the ${below ? "filter list" : "statement"} applies only its own draft`,
    () =>
      fixture(
        `${below ? "/search" : "/"}?invoice=..2026-11-30`,
        390,
        async (page) => {
          expect(await pill(page).textContent()).toBe("Rechnungsdatum bis 30. Nov.");
          const trigger = below ? page.locator(".k2-fbar-fold button") : pill(page);
          await trigger.tap();
          if (below)
            await page
              .getByRole("dialog")
              .getByRole("button", { name: /^Rechnungsdatum/ })
              .tap();
          await panel(page).waitFor();
          await settled(page);
          expect(await page.getByRole("dialog").count()).toBe(1);
          expect(await panel(page).getAttribute("data-presentation")).toBe("sheet");
          expect(await panel(page).getByRole("grid").count()).toBe(1);
          expect((await button(page, "Übernehmen").boundingBox())?.height).toBe(44);
          expect(await panel(page).getByRole("listbox").getAttribute("aria-orientation")).toBe("horizontal");
          expect(
            await panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight + 1),
          ).toBe(true);
          await day(page, "2026-11-12").tap();
          expect(await input(page, "Bis").inputValue()).toBe("30.11.2026");
          expect(param(page)).toBe("..2026-11-30");
          await button(page, "Übernehmen").tap();
          await closed(page);
          expect(param(page)).toBe("2026-11-12..2026-11-30");
          expect(await focused(trigger)).toBe(true);
          await pill(page).tap();
          await option(page, "Abrechnung").tap();
          await button(page, "Abbrechen").tap();
          await closed(page);
          expect(param(page)).toBe("2026-11-12..2026-11-30");
          await pill(page).tap();
          await button(page, "Entfernen").tap();
          await closed(page);
          expect(param(page)).toBeNull();
          expect(await pill(page).count()).toBe(0);
          expect(await focused(button(page, "Filter"))).toBe(true);
        },
        below ? "dark" : "light",
      ),
    20_000,
  );

test(
  "the column, its filter statement and history share one confirmed period and preserve the sort",
  () =>
    fixture("/table?other=keep#list", 1440, async (page) => {
      const trigger = page.locator(".k2-th-filter").first();
      const header = page.locator("th:has(.k2-th-sort)");
      const sort = page.locator(".k2-th-sort");
      const opacity = () => trigger.evaluate((node) => getComputedStyle(node).opacity);
      expect(await trigger.getAttribute("aria-label")).toBe("Nach Rechnungsdatum filtern");
      expect(await opacity()).toBe("0");
      await sort.hover();
      await settled(page);
      expect(await opacity()).toBe("1");
      await page.mouse.move(0, 0);
      await sort.press("Tab");
      expect(await focused(trigger)).toBe(true);
      await settled(page);
      expect(await opacity()).toBe("1");
      await page.keyboard.press("Enter");
      await panel(page).waitFor();
      await option(page, "Dieser Monat").click();
      expect(param(page)).toBeNull();
      await button(page, "Übernehmen").click();
      await closed(page);
      expect(await focused(trigger)).toBe(true);
      expect(await trigger.getAttribute("aria-label")).toContain("Dieser Monat");
      expect(await trigger.getAttribute("data-active")).toBe("");
      expect(await trigger.evaluate((node) => getComputedStyle(node, "::after").width)).toBe("6px");
      expect(param(page)).toBe("this-month");
      expect(await header.getAttribute("aria-sort")).toBe("descending");
      await sort.press("Enter");
      expect(await header.getAttribute("aria-sort")).toBe("ascending");
      expect(param(page)).toBe("this-month");
      await pill(page).click();
      await button(page, "Bis leeren, Ende offen").click();
      await button(page, "Übernehmen").click();
      await closed(page);
      expect(param(page)).toBe("2026-12-01..");
      expect(await trigger.getAttribute("aria-label")).toContain("ab 1. Dez.");
      await trigger.click();
      await button(page, "Entfernen").click();
      await closed(page);
      expect(await trigger.getAttribute("data-active")).toBeNull();
      expect(param(page)).toBeNull();
      expect(await focused(trigger)).toBe(true);
      await page.goBack();
      await page.getByRole("button", { name: /^Filter Rechnungsdatum ändern.*ab 1\. Dez\./ }).waitFor();
      expect(await header.getAttribute("aria-sort")).toBe("ascending");
      await page.goForward();
      await button(page, "Nach Rechnungsdatum filtern").waitFor();
      expect(param(page, "other")).toBe("keep");
      expect(new URL(page.url()).hash).toBe("#list");
    }),
  20_000,
);

test(
  "a fixed sort direction and a lock keep the touch filter clear of the grip at minimum width",
  () =>
    fixture("/table?fixed=1", 700, async (page) => {
      const grips = page.locator(".k2-cgrip");
      await grips.last().press("Home");
      await settled(page);
      const header = page.locator("th[aria-sort]");
      expect(await header.locator(".k2-th-sort").count()).toBe(0);
      const lock = await header.locator(".k2-cell-lock").boundingBox();
      const filter = await header.locator(".k2-th-filter").boundingBox();
      const grip = await grips.last().boundingBox();
      if (!lock || !filter || !grip) throw new Error("Missing date column controls");
      expect(filter.x).toBeGreaterThanOrEqual(lock.x + lock.width);
      expect(filter.x + filter.width).toBeLessThanOrEqual(grip.x);
      await page.touchscreen.tap(filter.x + filter.width - 1, filter.y + filter.height / 2);
      await panel(page).waitFor();
      expect(await panel(page).getAttribute("data-presentation")).toBe("sheet");
    }),
  20_000,
);

test(
  "touch leaves separate hits for sort, column filter and both grips, including after a resize",
  () =>
    fixture(
      "/table?invoice=never",
      700,
      async (page) => {
        const trigger = page.locator(".k2-th-filter").first();
        const sort = page.locator(".k2-th-sort");
        const grips = page.locator(".k2-cgrip");
        const measure = async () => {
          const area = await trigger.boundingBox();
          const left = await grips.first().boundingBox();
          const right = await grips.last().boundingBox();
          const text = await sort.boundingBox();
          if (!area || !left || !right || !text) throw new Error("Missing date column controls");
          expect(area.width).toBe(44);
          expect(area.height).toBe(44);
          expect(text.x).toBeGreaterThanOrEqual(left.x + left.width);
          expect(text.x + text.width).toBeLessThanOrEqual(area.x);
          expect(area.x + area.width).toBeLessThanOrEqual(right.x);
          expect(await trigger.evaluate((node) => getComputedStyle(node).opacity)).toBe("1");
          await page.touchscreen.tap(area.x + area.width - 1, area.y + area.height / 2);
          await panel(page).waitFor();
          expect(await panel(page).getAttribute("data-presentation")).toBe("sheet");
          await page.keyboard.press("Escape");
          await closed(page);
        };
        await measure();
        await grips.last().press("Home");
        await settled(page);
        await measure();
        await page.locator(".k2-th-filter").last().tap();
        await panel(page).waitFor();
        expect(await option(page, "Heute").getAttribute("aria-selected")).toBe("true");
        expect(await button(page, "Entfernen").count()).toBe(0);
        expect(await button(page, "Bis leeren, Ende offen").count()).toBe(0);
        await button(page, "Abbrechen").click();
        await closed(page);
        expect(param(page)).toBe("never");
      },
      "dark",
    ),
  20_000,
);
