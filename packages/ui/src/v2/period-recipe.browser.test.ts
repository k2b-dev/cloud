import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import type { states } from "../../skills/k2b-ui/recipes/period-picker";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import { describeV2Page, measureV2Layout, visibleTexts } from "./testing";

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
    await page.setContent(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8">${script}<style>${css}</style></head>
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
  "the invoice count and rows follow only the applied period, including an open end and removal",
  () =>
    example("", 1440, async (page) => {
      const pill = button(page, /^Edit filter Invoice date .*$/);
      const count = (text: string) => page.getByText(text, { exact: true }).waitFor();
      await pill.press("Enter");
      await option(page, "Last 7 days").click();
      await settled(page);
      // The compact bar around the pill must leave the panel's full-size controls alone.
      expect((await button(page, "Apply").boundingBox())?.height).toBe(36);
      await count("7 of 12");
      await button(page, "Apply").click();
      await closed(page);
      await count("2 of 12");
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-" }).count()).toBe(2);
      await pill.click();
      await button(page, "Clear To, leave the end open").click();
      await button(page, "Apply").click();
      await closed(page);
      expect(await pill.textContent()).toContain("from 14 Dec");
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-0512" }).count()).toBe(1);
      await button(page, "Remove filter Invoice date").click();
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-" }).count()).toBe(12);
    }),
  15_000,
);

test(
  "the report lists the invoices of the applied period while editing, enforces 92 days and returns focus to its trigger",
  () =>
    example("report", 390, async (page) => {
      const trigger = button(page, /^Change period,/);
      const shown = () => visibleTexts(page.getByRole("listitem"));
      const before = await shown();
      expect(before.map((text) => text.match(/R-\d+/)?.[0])).toEqual(["R-0507", "R-0506", "R-0505", "R-0504", "R-0503", "R-0502"]);
      await button(page, /^Previous period/).tap();
      expect(await trigger.innerText()).toContain("1 Aug");
      expect(await shown()).toEqual([expect.stringContaining("R-0501")]);
      await button(page, /^Previous period/).tap();
      await page.getByText("There are no invoices in this period.").waitFor();
      await button(page, /^Next period/).tap();
      await button(page, /^Next period/).tap();
      expect(await shown()).toEqual(before);
      await trigger.press("Enter");
      await option(page, "This year").click();
      await settled(page);
      expect((await button(page, "Apply").boundingBox())?.height).toBe(44);
      expect(await button(page, "Apply").isDisabled()).toBe(true);
      expect(await page.getByRole("dialog").getByRole("status").textContent()).toContain("At most 92 days");
      await button(page, "Cancel").click();
      await closed(page);
      expect(await shown()).toEqual(before);
      expect(await trigger.evaluate((node) => node === document.activeElement)).toBe(true);
      await trigger.click();
      await option(page, "Today").press("Enter");
      await closed(page);
      expect(await trigger.innerText()).toContain("20 Dec 2026");
      expect(await button(page, "No later period").isDisabled()).toBe(true);
      expect(await shown()).toEqual([expect.stringContaining("R-0512")]);
    }),
  15_000,
);

test(
  "the heading and FilterBar share the invoice query without losing the search",
  () =>
    example("column", 1440, async (page) => {
      await page.getByRole("searchbox").fill("Clover");
      await button(page, /^Edit Invoice date filter/).click();
      await option(page, "This month").press("Enter");
      await closed(page);
      const pill = button(page, "Edit filter Invoice date This month");
      await pill.waitFor({ state: "visible" });
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-0511" }).count()).toBe(1);
      await pill.click();
      await option(page, "Last month").dblclick();
      await closed(page);
      await button(page, /Invoice date filter.*Last month/).waitFor({ state: "visible" });
      expect(await page.getByRole("searchbox").inputValue()).toBe("Clover");
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-" }).allTextContents()).toEqual([
        expect.stringContaining("R-0506"),
      ]);
      await page.getByRole("searchbox").fill("R-0512");
      await button(page, "clear the search").click();
      expect(await page.getByRole("searchbox").inputValue()).toBe("");
      // Clearing the search keeps the period.
      await button(page, /Invoice date filter.*Last month/).waitFor({ state: "visible" });
      expect(await page.getByRole("row").filter({ visible: true, hasText: "R-" }).count()).toBe(5);
    }),
  15_000,
);
