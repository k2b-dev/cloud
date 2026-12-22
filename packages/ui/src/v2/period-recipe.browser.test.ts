import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import type { states } from "../../skills/k2b-ui/recipes/period-picker";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { describeV2Page, measureV2Layout } from "./testing";

let browser: Browser;
let client: string;
let render: typeof import("../../test/v2-period-recipe.server").render;
const css = await Bun.file(resolve(import.meta.dir, "v2.css")).text();

beforeAll(async () => {
  const server = await bundleV2Entry("v2-period-recipe.server.tsx", "ssr");
  ({ render } = await import(`data:text/javascript;base64,${Buffer.from(server).toString("base64")}`));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-period-recipe.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

async function example(scene: keyof typeof states | "", width: number, run: (page: Page) => Promise<void>) {
  const page = await browser.newPage({
    viewport: { width, height: 844 },
    hasTouch: width < 1024,
    timezoneId: "America/Los_Angeles",
    reducedMotion: "reduce",
  });
  const errors = pageErrors(page);
  page.setDefaultTimeout(3000);
  try {
    const { html, script } = render(scene);
    await page.setContent(`<!doctype html><html lang="de"><head><meta charset="utf-8">${script}<style>${css}</style></head>
      <body class="k2-ui" data-theme="${width < 1024 ? "dark" : "light"}"><div id="root" data-scene="${scene}">${html}</div></body></html>`);
    const first = await page.locator("#root").innerText();
    await page.addScriptTag({ content: client });
    await page.locator("#root[data-hydrated]").waitFor();
    await settled(page);
    expect(await page.locator("#root").innerText()).toBe(first);
    expect(await describeV2Page(page)).not.toContain("Problems");
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
const option = (page: Page, name: string) => page.getByRole("option", { name, exact: true });
const closed = (page: Page) => page.getByRole("dialog").waitFor({ state: "hidden" });

test(
  "the invoice total and rows follow only the applied period, including an open end and removal",
  () =>
    example("", 1440, async (page) => {
      const pill = button(page, /^Filter Rechnungsdatum .* bearbeiten$/);
      const head = page.locator('[data-slot="head"]').first();
      await pill.press("Enter");
      await option(page, "Letzte 7 Tage").click();
      await settled(page);
      // The compact bar around the pill must leave the panel's full-size controls alone.
      expect((await button(page, "Übernehmen").boundingBox())?.height).toBe(36);
      expect(await head.innerText()).toContain("3.279,40");
      await button(page, "Übernehmen").click();
      await closed(page);
      expect(await head.innerText()).toContain("495,50");
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-" }).count()).toBe(2);
      await pill.click();
      await button(page, "Bis leeren, Ende offen").click();
      await button(page, "Übernehmen").click();
      await closed(page);
      expect(await pill.textContent()).toContain("ab 14. Dez.");
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-0512" }).count()).toBe(1);
      await button(page, "Filter Rechnungsdatum entfernen").click();
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-" }).count()).toBe(12);
    }),
  15_000,
);

test(
  "the report keeps the applied figures while editing, enforces 92 days and returns focus to its trigger",
  () =>
    example("report", 390, async (page) => {
      const trigger = button(page, /^Zeitraum ändern,/);
      const report = page.getByRole("region", { name: "Rechnungsbetrag" });
      const before = await report.innerText();
      expect(before).toContain("1.435,00");
      expect(before).toContain("694,00");
      await button(page, /^Voriger Zeitraum/).tap();
      expect(await trigger.innerText()).toContain("01.08.");
      expect(await report.innerText()).toContain("478,00");
      await button(page, /^Nächster Zeitraum/).tap();
      expect(await report.innerText()).toBe(before);
      await trigger.press("Enter");
      await option(page, "Dieses Jahr").click();
      await settled(page);
      expect((await button(page, "Übernehmen").boundingBox())?.height).toBe(44);
      expect(await button(page, "Übernehmen").isDisabled()).toBe(true);
      expect(await page.getByRole("dialog").getByRole("status").textContent()).toContain("Höchstens 92 Tage");
      await button(page, "Abbrechen").click();
      await closed(page);
      expect(await report.innerText()).toBe(before);
      expect(await trigger.evaluate((node) => node === document.activeElement)).toBe(true);
      await trigger.click();
      await option(page, "Heute").press("Enter");
      await closed(page);
      expect(await trigger.innerText()).toContain("20.12.2026");
      expect(await button(page, "Kein späterer Zeitraum").isDisabled()).toBe(true);
      expect(await report.innerText()).toContain("168,00");
      expect(await report.innerText()).toContain("1 Rechnung");
    }),
  15_000,
);

test(
  "the heading and FilterBar share the invoice query without losing the search",
  () =>
    example("column", 1440, async (page) => {
      await page.getByRole("searchbox").fill("Klee");
      await button(page, /^Filter Rechnungsdatum ändern/).click();
      await option(page, "Dieser Monat").press("Enter");
      await closed(page);
      const pill = button(page, "Filter Rechnungsdatum Dieser Monat bearbeiten");
      await pill.waitFor({ state: "visible" });
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-0511" }).count()).toBe(1);
      await pill.click();
      await option(page, "Vormonat").dblclick();
      await closed(page);
      await button(page, /Rechnungsdatum ändern.*Vormonat/).waitFor({ state: "visible" });
      expect(await page.getByRole("searchbox").inputValue()).toBe("Klee");
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-" }).allTextContents()).toEqual([
        expect.stringContaining("R-0506"),
      ]);
      await page.getByRole("searchbox").fill("R-0512");
      await button(page, "Alle anzeigen").click();
      expect(await page.getByRole("searchbox").inputValue()).toBe("");
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-" }).count()).toBe(12);
    }),
  15_000,
);
