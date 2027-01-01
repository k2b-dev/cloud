import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { iconFontFile, iconSheet } from "../../test/icon-font";
import { bundleV2Entry } from "../../test/v2-bundle";

let browser: Browser;
let bundle: string;
let render: typeof import("../../test/v2-period.server").render;
let renderPicker: typeof import("../../test/v2-period.server").renderPicker;
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");

beforeAll(async () => {
  const ssr = await bundleV2Entry("v2-period.server.tsx", "ssr");
  ({ render, renderPicker } = await import(`data:text/javascript;base64,${Buffer.from(ssr).toString("base64")}`));
  bundle = await bundleV2Entry("v2-period.client.tsx", "dom");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const pill = (page: Page) => page.locator(".k2-stmt-b").first();
const panel = (page: Page) => page.getByRole("dialog");
const option = (page: Page, name: string) => page.getByRole("option", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const day = (page: Page, date: string) => page.locator(`[data-day="${date}"]`);
const field = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
const focused = (target: Locator) => target.evaluate((element) => document.activeElement === element);
const status = (page: Page) => page.getByRole("status").textContent();

const fixture = async (width: number, run: (page: Page) => Promise<void>, locale = "de-DE", theme = "light") => {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    hasTouch: width < 1024,
    reducedMotion: "reduce",
    timezoneId: "America/Los_Angeles",
    locale,
  });
  const errors = pageErrors(page);
  page.setDefaultTimeout(3000);
  try {
    const { html, script, messages } = render(locale);
    expect(messages).toEqual([]);
    await page.route("http://period.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/tabler-icons.css") return route.fulfill({ contentType: "text/css", body: iconSheet() });
      if (path !== "/") return route.fulfill({ path: iconFontFile(path) });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html>
        <html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}
        <link rel="stylesheet" href="/tabler-icons.css"><style>${css}
        body { margin: 0; background: var(--k2-surface); } form { display: flex; flex-wrap: wrap; align-items: start; gap: 8px; padding: 16px; }
        form > div { width: 100%; overflow-wrap: anywhere; }</style></head>
        <body class="k2-ui" data-theme="${theme}"><div id="root">${html}</div></body></html>`,
      });
    });
    await page.goto("http://period.test/");
    await settled(page);
    const before = await pill(page).boundingBox();
    const text = await pill(page).textContent();
    expect(await pill(page).isDisabled()).toBe(true);
    expect(await panel(page).count()).toBe(0);
    await page.addScriptTag({ content: bundle });
    await page.waitForSelector("html[data-hydrated]");
    await settled(page);
    expect(await pill(page).boundingBox()).toEqual(before);
    expect(await pill(page).textContent()).toBe(text);
    expect(await pill(page).isEnabled()).toBe(true);
    expect(await page.locator(".k2-stmt-b").nth(1).isDisabled()).toBe(true);
    await run(page);
    expect(await page.locator("#events").textContent()).not.toContain("submitted");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("the server names calendar units, keeps the full dates accessible and rejects contradictory limits before opening", () => {
  const props = { label: "Datum", now: new Date("2026-12-19T23:30:00Z"), timeZone: "Europe/Berlin", max: "today", onChange: () => {} };
  for (const [from, to, label] of [
    ["2026-11-11", "2026-11-11", "Mittwoch"],
    ["2026-11-09", "2026-11-15", "Woche"],
    ["2026-11-01", "2026-11-30", "November 2026"],
    ["2026-12-01", "2026-12-20", "Dezember 2026"],
    ["2026-10-01", "2026-12-20", "4. Quartal 2026"],
    ["2026-01-01", "2026-12-20", "2026"],
  ] as const) {
    const markup = renderPicker({ ...props, value: { kind: "range", from, to } });
    expect(markup).toContain(`Filter Datum ${label} bearbeiten`);
    expect(markup).toContain('aria-description="');
    expect(markup).not.toContain('role="dialog"');
  }
  // @ts-expect-error A JavaScript caller may still pass the two incompatible options.
  expect(() => renderPicker({ ...props, openEnded: true, maxDays: 2 })).toThrow(/openEnded/);
});

test(
  "the statements hydrate in place, the first day takes focus, and editing waits for Apply",
  () =>
    fixture(1440, async (page) => {
      expect(await pill(page).textContent()).toBe("Rechnungsdatum 11. Nov. – 11. Dez.");
      await pill(page).press("Enter");
      await panel(page).waitFor();
      await settled(page);
      expect(await panel(page).getAttribute("data-presentation")).toBe("popover");
      expect(await page.getByRole("dialog", { name: "Rechnungsdatum wählen" }).count()).toBe(1);
      expect(await pill(page).getAttribute("aria-expanded")).toBe("true");
      expect(await page.getByRole("grid").count()).toBe(2);
      expect((await panel(page).boundingBox())?.width).toBe(816);
      expect((await panel(page).boundingBox())?.height).toBe(474);
      expect((await button(page, "Übernehmen").boundingBox())?.height).toBe(36);
      expect((await page.locator(".k2-period-bound .k2-input").first().boundingBox())?.height).toBe(36);
      expect(await page.getByRole("grid").evaluateAll((grids) => grids.map((grid) => grid.clientWidth))).toEqual([252, 252]);
      expect(await focused(day(page, "2026-11-11"))).toBe(true);
      expect(await page.locator("[data-day][tabindex='0']").count()).toBe(1);
      expect(await status(page)).toBe("31 Tage");
      expect(await day(page, "2026-12-20").getAttribute("aria-current")).toBe("date");
      expect(await day(page, "2026-12-21").getAttribute("aria-disabled")).toBe("true");
      expect(await field(page, "Von").inputValue()).toBe("11.11.2026");
      await option(page, "Dieser Monat").click();
      expect(await status(page)).toBe("20 Tage");
      expect(await field(page, "Bis").inputValue()).toBe("20.12.2026");
      expect(await page.locator("#events").textContent()).toBe("");
      await page.keyboard.press("Escape");
      await panel(page).waitFor({ state: "hidden" });
      expect(await focused(pill(page))).toBe(true);
      expect(await pill(page).textContent()).toBe("Rechnungsdatum 11. Nov. – 11. Dez.");
      await pill(page).click();
      await option(page, "Letzte 7 Tage").click();
      expect(await status(page)).toBe("7 Tage");
      await button(page, "Übernehmen").click();
      await panel(page).waitFor({ state: "hidden" });
      expect(await page.locator("#applied").textContent()).toBe('{"kind":"preset","preset":"last-7-days"}');
      expect(await pill(page).textContent()).toBe("Rechnungsdatum Letzte 7 Tage");
      expect(await page.locator("#events").textContent()).toBe("apply");
    }),
  15_000,
);

test(
  "open ends fade at the visible boundary, survive Apply and fill the missing side on the next day",
  () =>
    fixture(1440, async (page) => {
      await pill(page).click();
      await button(page, "Bis leeren, Ende offen").click();
      expect(await focused(field(page, "Bis"))).toBe(true);
      expect(await field(page, "Bis").inputValue()).toBe("");
      expect(await field(page, "Bis").getAttribute("placeholder")).toBe("Offen, ohne Ende");
      expect(await status(page)).toBe("Ab 11. November 2026, Ende offen");
      expect(await page.locator("[data-fade=end] button").getAttribute("data-day")).toBe("2026-12-20");
      expect(await day(page, "2026-12-20").textContent()).toContain("offen →");
      await field(page, "Von").fill("2020-01-01");
      await button(page, "Übernehmen").click();
      expect(await pill(page).textContent()).toBe("Rechnungsdatum ab 1. Jan. 2020");
      expect(await page.locator("#applied").textContent()).toBe('{"kind":"range","from":"2020-01-01"}');
      await pill(page).click();
      await day(page, "2020-02-29").hover();
      expect(await status(page)).toContain("60 Tage");
      expect(await page.locator("[data-fade]").count()).toBe(0);
      expect(await page.locator("[data-preview]").count()).toBe(60);
      await day(page, "2020-02-29").click();
      expect(await status(page)).toBe("60 Tage");
      expect(await page.locator("[data-preview]").count()).toBe(0);
      await button(page, "Von leeren, Anfang offen").click();
      expect(await focused(field(page, "Von"))).toBe(true);
      expect(await status(page)).toBe("Bis 29. Februar 2020, Anfang offen");
      expect(await page.locator("[data-fade=start] button").getAttribute("data-day")).toBe("2020-01-01");
      await field(page, "Bis").fill("30.11.26");
      await field(page, "Bis").press("Enter");
      expect(await pill(page).textContent()).toBe("Rechnungsdatum bis 30. Nov.");
      await pill(page).click();
      await day(page, "2026-11-27").click();
      expect(await status(page)).toBe("4 Tage");
      await button(page, "Von leeren, Anfang offen").click();
      await button(page, "Bis leeren, Ende offen").click();
      expect(await button(page, "Übernehmen").isDisabled()).toBe(true);
      expect(await page.locator("[data-fade]").count()).toBe(0);
      await button(page, "Abbrechen").click();
      expect(await page.locator("#applied").textContent()).toBe('{"kind":"range","to":"2026-11-30"}');
      await pill(page).click();
      await button(page, "Entfernen").click();
      expect(await page.locator("#events").textContent()).toBe("apply,apply,remove");
      await button(page, "Filter Rechnungsdatum entfernen").click();
      expect(await page.locator("#events").textContent()).toBe("apply,apply,remove,remove");
    }),
  20_000,
);

test(
  "a preset waits on one press, applies once on double click and Enter, and can be a domain code without days",
  () =>
    fixture(1440, async (page) => {
      await pill(page).click();
      await option(page, "Vormonat").dblclick();
      await panel(page).waitFor({ state: "hidden" });
      expect(await focused(pill(page))).toBe(true);
      expect(await page.locator("#events").textContent()).toBe("apply");
      expect(await pill(page).textContent()).toContain("Vormonat");
      await pill(page).press("Enter");
      await settled(page);
      expect(await focused(option(page, "Vormonat"))).toBe(true);
      await page.keyboard.press("Home");
      expect(await focused(option(page, "Heute"))).toBe(true);
      await page.keyboard.press("ArrowDown");
      expect(await focused(option(page, "Gestern"))).toBe(true);
      expect(await status(page)).toBe("1 Tag");
      expect(await page.locator("#events").textContent()).toBe("apply");
      await page.keyboard.press("Enter");
      await panel(page).waitFor({ state: "hidden" });
      expect(await pill(page).textContent()).toContain("Gestern");
      await page.getByRole("button", { name: /Login Nie/ }).click();
      expect(await field(page, "Von").inputValue()).toBe("");
      expect(await field(page, "Bis").inputValue()).toBe("");
      expect(await status(page)).toBe("Nie");
      await option(page, "Nie").press("Enter");
      expect(await page.locator("#events").textContent()).toBe('apply,apply,{"kind":"preset","preset":"never"}');
    }),
  15_000,
);

test(
  "date keys at both ends of the URL grammar survive editing without a 1900 offset or duplicate days",
  () =>
    fixture(1440, async (page) => {
      await page.getByRole("button", { name: /Login Nie/ }).click();
      const from = field(page, "Von");
      const to = field(page, "Bis");
      await from.fill("0099-02-28");
      await from.press("Enter");
      expect(await from.inputValue()).toBe("0099-02-28");
      expect(await day(page, "0099-02-28").count()).toBe(1);
      await to.fill("9999-12-31");
      await to.press("Tab");
      expect(await day(page, "9999-12-31").count()).toBe(1);
      expect(await button(page, "Nächster Monat").isDisabled()).toBe(true);
      await from.fill("0000-02-29");
      await from.press("Tab");
      expect(await from.inputValue()).toBe("0000-02-29");
      expect(await button(page, "Vorheriger Monat").isDisabled()).toBe(true);
      await button(page, "Übernehmen").click();
      expect(await page.locator("#events").textContent()).toBe('{"kind":"range","from":"0000-02-29","to":"9999-12-31"}');
    }),
  15_000,
);

test(
  "month and year navigation replaces only its month and returns focus on Escape or selection",
  () =>
    fixture(1440, async (page) => {
      await pill(page).click();
      const november = button(page, "November 2026");
      await november.waitFor();
      const height = (await panel(page).boundingBox())?.height;
      await november.click();
      await page.locator('[data-month="2026-11-01"]').waitFor();
      expect((await panel(page).boundingBox())?.height).toBe(height);
      expect(await page.locator("[data-month]").count()).toBe(12);
      expect(await page.getByRole("grid", { name: "Dezember 2026" }).count()).toBe(1);
      expect(await focused(page.locator('[data-month="2026-11-01"]'))).toBe(true);
      await field(page, "Von").focus();
      await page.keyboard.press("Escape");
      expect(await focused(november)).toBe(true);
      expect(await page.locator("[data-month]").count()).toBe(0);
      await november.press("Enter");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("PageUp");
      expect(await focused(page.locator('[data-month="2025-05-01"]'))).toBe(true);
      await page.keyboard.press("Enter");
      expect(await focused(day(page, "2025-05-11"))).toBe(true);
      expect(await page.locator("[data-month-heading]").allTextContents()).toEqual(["Mai 2025", "Juni 2025"]);
      await button(page, "Juni 2025").click();
      await button(page, "Folgejahr, 2026").click();
      expect(await button(page, "Folgejahr, 2027").isDisabled()).toBe(true);
      await page.getByRole("gridcell", { name: "Dezember 2026", exact: true }).click();
      expect(await page.locator("[data-month-heading]").allTextContents()).toEqual(["November 2026", "Dezember 2026"]);
      expect(await focused(button(page, "Dezember 2026"))).toBe(true);
      await button(page, "Dezember 2026").click();
      await button(page, "Vorjahr, 2025").click();
      await page.getByRole("gridcell", { name: "Mai 2025" }).click();
      expect(await page.locator("[data-month-heading]").allTextContents()).toEqual(["Mai 2025", "Juni 2025"]);
      expect(await focused(button(page, "Mai 2025"))).toBe(true);
      await page.keyboard.press("Escape");
      expect(await page.locator("#events").textContent()).toBe("");
      await page.getByRole("button", { name: /Filter Datum/ }).click();
      await button(page, "Oktober 2026").click();
      const december = page.getByRole("gridcell", { name: "Dezember 2026" });
      expect(await december.isDisabled()).toBe(true);
      await page.keyboard.press("End");
      expect(await focused(page.locator('[data-month="2026-10-01"]'))).toBe(true);
      await page.keyboard.press("Space");
      expect(await page.locator("[data-month-heading]").allTextContents()).toEqual(["September 2026", "Oktober 2026"]);
    }),
  20_000,
);

test(
  "the day grid previews across months, keeps focus through a year jump and scopes Tab and Escape",
  () =>
    fixture(
      1440,
      async (page) => {
        await pill(page).press("Enter");
        await panel(page).waitFor();
        await settled(page);
        await page.keyboard.press("Home");
        expect(await focused(day(page, "2026-11-09"))).toBe(true);
        await page.keyboard.press("End");
        expect(await focused(day(page, "2026-11-15"))).toBe(true);
        await page.keyboard.press("Shift+PageUp");
        expect(await focused(day(page, "2025-11-15"))).toBe(true);
        await page.keyboard.press("Shift+PageDown");
        expect(await focused(day(page, "2026-11-15"))).toBe(true);
        await page.keyboard.press("PageUp");
        expect(await focused(day(page, "2026-10-15"))).toBe(true);
        await page.keyboard.press("Enter");
        expect(await status(page)).toBe("Ab 15. Oktober 2026, Ende offen");
        await page.keyboard.press("PageDown");
        expect(await focused(day(page, "2026-11-15"))).toBe(true);
        expect(await status(page)).toContain("32 Tage");
        await page.keyboard.press("Tab");
        expect(await status(page)).toBe("Ab 15. Oktober 2026, Ende offen");
        expect(await page.locator("[data-preview]").count()).toBe(0);
        await page.keyboard.press("Shift+Tab");
        expect(await focused(day(page, "2026-11-15"))).toBe(true);
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("Space");
        expect(await status(page)).toBe("33 Tage");
        expect(await field(page, "Von").inputValue()).toBe("15.10.2026");
        expect(await field(page, "Bis").inputValue()).toBe("16.11.2026");
        expect(await page.locator("[data-preview]").count()).toBe(0);
        expect(await page.locator("[data-in]").count()).toBe(33);
        await button(page, "Übernehmen").focus();
        await page.keyboard.press("Tab");
        expect(await focused(option(page, "Eigener Zeitraum"))).toBe(true);
        await page.keyboard.press("Shift+Tab");
        expect(await focused(button(page, "Übernehmen"))).toBe(true);
        await page.keyboard.press("Escape");
        await panel(page).waitFor({ state: "hidden" });
        expect(await focused(pill(page))).toBe(true);
        expect(await page.locator("#events").textContent()).toBe("");
      },
      "de-DE",
      "dark",
    ),
  15_000,
);

test(
  "a controlled trigger enforces max and maxDays on presets, calendar, keyboard and text without stale submissions",
  () =>
    fixture(1440, async (page) => {
      const report = button(page, "Auswertung");
      await report.click();
      expect(await page.locator("#controlled").getAttribute("data-open")).toBe("true");
      expect(await page.locator(".k2-period-bound button").count()).toBe(0);
      const apply = button(page, "Übernehmen");
      expect(await status(page)).toBe("81 Tage");
      await field(page, "Von").fill("31.08.26");
      await field(page, "Von").press("Enter");
      expect(await status(page)).toBe("Höchstens 92 Tage. Gewählt sind 112.");
      expect(await apply.isDisabled()).toBe(true);
      await option(page, "Dieses Jahr").dblclick();
      expect(await status(page)).toContain("354");
      expect(await apply.isDisabled()).toBe(true);
      await field(page, "Von").fill("30.02.2026");
      await field(page, "Von").press("Tab");
      expect(await field(page, "Von").getAttribute("aria-invalid")).toBe("true");
      expect(await status(page)).toContain("Datum nicht lesbar");
      await field(page, "Bis").fill("19.12.2026");
      await field(page, "Bis").press("Enter");
      expect(await field(page, "Von").inputValue()).toBe("30.02.2026");
      expect(await apply.isDisabled()).toBe(true);
      await option(page, "Eigener Zeitraum").press("Enter");
      expect(await field(page, "Von").inputValue()).toBe("30.02.2026");
      expect(await apply.isDisabled()).toBe(true);
      await field(page, "Von").fill("1.10.");
      await field(page, "Von").press("Tab");
      await field(page, "Bis").fill("21.12.26");
      await field(page, "Bis").press("Enter");
      expect(await status(page)).toContain("20.12.2026");
      expect(await apply.isDisabled()).toBe(true);
      expect(await page.locator("#events").textContent()).toBe("");
      await option(page, "Vormonat").click();
      await field(page, "Von").fill("2026-08-31");
      await field(page, "Von").press("Tab");
      expect(await status(page)).toBe("92 Tage");
      expect(await apply.isEnabled()).toBe(true);
      await field(page, "Von").focus();
      await day(page, "2026-08-31").click();
      expect(await apply.isDisabled()).toBe(true);
      await button(page, "Nächster Monat").click();
      await button(page, "Nächster Monat").click();
      expect(await day(page, "2026-11-30").isEnabled()).toBe(true);
      await button(page, "Nächster Monat").click();
      expect(await day(page, "2026-12-01").isDisabled()).toBe(true);
      await day(page, "2026-11-30").press("ArrowRight");
      await page.keyboard.press("Enter");
      expect(await apply.isDisabled()).toBe(true);
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("Space");
      await apply.click();
      await panel(page).waitFor({ state: "hidden" });
      expect(await focused(report)).toBe(true);
      expect(await page.locator("#controlled").getAttribute("data-open")).toBe("false");
      expect(await page.locator("#controlled").textContent()).toBe('{"kind":"range","from":"2026-08-31","to":"2026-11-30"}');
      expect(await page.locator("#events").textContent()).toBe("report");
    }),
  20_000,
);

test(
  "typed reversed ends swap on blur and outside dismissal drops the draft",
  () =>
    fixture(1440, async (page) => {
      await pill(page).click();
      await field(page, "Von").fill("15.12.26");
      await field(page, "Von").press("Tab");
      expect(await field(page, "Von").inputValue()).toBe("11.12.2026");
      expect(await field(page, "Bis").inputValue()).toBe("15.12.2026");
      expect(await status(page)).toBe("5 Tage. Von und Bis getauscht.");
      await page.mouse.click(1200, 710);
      await panel(page).waitFor({ state: "hidden" });
      expect(await page.locator("#events").textContent()).toBe("");
      await pill(page).click();
      expect(await field(page, "Von").inputValue()).toBe("11.11.2026");
      await field(page, "Bis").fill("11.11.26");
      await field(page, "Bis").press("Enter");
      await panel(page).waitFor({ state: "hidden" });
      expect(await page.locator("#applied").textContent()).toBe('{"kind":"range","from":"2026-11-11","to":"2026-11-11"}');
      expect(await pill(page).textContent()).toBe("Rechnungsdatum Mittwoch");
      expect(await pill(page).getAttribute("aria-description")).toBe("11. November 2026");
    }),
  15_000,
);

test(
  "a phone sheet has a horizontal list, a single month and room for both actions in the dark",
  () =>
    fixture(
      390,
      async (page) => {
        await pill(page).tap();
        await panel(page).waitFor();
        await settled(page);
        expect(await panel(page).getAttribute("data-presentation")).toBe("sheet");
        expect(await panel(page).getAttribute("aria-modal")).toBe("true");
        expect(await page.getByRole("grid").count()).toBe(1);
        expect(await page.getByRole("listbox").getAttribute("aria-orientation")).toBe("horizontal");
        const box = await panel(page).boundingBox();
        expect(box?.width).toBe(390);
        expect(Math.abs(box!.y + box!.height - 844)).toBeLessThan(2);
        expect(box?.height).toBe(598);
        expect(await panel(page).evaluate((panel) => panel.scrollWidth - panel.clientWidth)).toBe(0);
        expect((await button(page, "Übernehmen").boundingBox())?.height).toBe(44);
        const today = day(page, "2026-12-20");
        expect(await today.getAttribute("aria-current")).toBe("date");
        expect((await today.boundingBox())?.height).toBe(40);
        await page.setViewportSize({ width: 320, height: 844 });
        await settled(page);
        for (const bound of ["Von", "Bis"]) {
          expect(await field(page, bound).evaluate((input) => input.scrollWidth <= input.clientWidth + 1)).toBe(true);
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await settled(page);
        await button(page, "Dezember 2026").tap();
        expect(await page.locator("[data-month]").count()).toBe(12);
        await page.getByRole("gridcell", { name: "November 2026" }).tap();
        expect(await page.getByRole("grid").count()).toBe(1);
        await day(page, "2026-11-07").tap();
        await day(page, "2026-11-14").tap();
        expect(await status(page)).toBe("8 Tage");
        await option(page, "Eigener Zeitraum").press("ArrowLeft");
        expect(await focused(option(page, "Vorjahr"))).toBe(true);
        await page.keyboard.press("ArrowRight");
        expect(await focused(option(page, "Eigener Zeitraum"))).toBe(true);
        await option(page, "Dieser Monat").tap();
        expect(await status(page)).toBe("20 Tage");
        await button(page, "Übernehmen").tap();
        await panel(page).waitFor({ state: "hidden" });
        expect(await pill(page).textContent()).toBe("Rechnungsdatum Dieser Monat");
        expect(await page.locator("#events").textContent()).toBe("apply");
      },
      "de-DE",
      "dark",
    ),
  20_000,
);

test(
  "turning the window keeps the controlled panel's draft, its focus and the chosen month in the new presentation",
  () =>
    fixture(1440, async (page) => {
      await button(page, "Auswertung").click();
      await option(page, "Dieser Monat").click();
      for (const width of [390, 320, 1024]) {
        await page.setViewportSize({ width, height: 844 });
        const phone = width < 1024;
        await page.locator(`[role="dialog"][data-presentation="${phone ? "sheet" : "popover"}"]`).waitFor();
        await settled(page);
        expect(await page.getByRole("grid").count()).toBe(phone ? 1 : 2);
        await button(page, "Dezember 2026").waitFor({ state: "visible" });
        expect(await panel(page).evaluate((panel) => panel.scrollWidth - panel.clientWidth)).toBe(0);
        expect(await focused(option(page, "Dieser Monat"))).toBe(true);
        expect(await status(page)).toBe("20 Tage");
        expect(await page.locator("#controlled").getAttribute("data-open")).toBe("true");
        expect(await page.locator("#events").textContent()).toBe("");
      }
      await page.keyboard.press("Enter");
      await panel(page).waitFor({ state: "hidden" });
      expect(await focused(button(page, "Auswertung"))).toBe(true);
      expect(await page.locator("#controlled").textContent()).toBe('{"kind":"preset","preset":"this-month"}');
    }),
  20_000,
);

test(
  "without presets the calendar stays usable, closed by default, with the inherited English week and numeric dates",
  () =>
    fixture(
      1024,
      async (page) => {
        await page.getByRole("button", { name: /Edit filter Datum/ }).click();
        expect(await page.getByRole("listbox").count()).toBe(0);
        expect(await page.getByRole("columnheader").first().textContent()).toBe("Sun");
        expect(await button(page, "Apply").isDisabled()).toBe(true);
        expect(await field(page, "From").getAttribute("placeholder")).toBe("MM/DD/YYYY");
        await field(page, "From").fill("10/01/2026");
        await field(page, "From").press("Enter");
        expect(await focused(field(page, "To"))).toBe(true);
        expect(await button(page, "Apply").isDisabled()).toBe(true);
        await field(page, "To").fill("10/12/2026");
        expect(await status(page)).toBe("12 days");
        await field(page, "To").press("Enter");
        expect(await page.locator("#events").textContent()).toBe('{"kind":"range","from":"2026-10-01","to":"2026-10-12"}');
      },
      "en-US",
    ),
  15_000,
);
