import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-steps-run.client";
import { measureV2Layout } from "./testing";

// The steps of a run (test/v2-steps-run.client.tsx): done ✓, failed ✕ in red, skipped – quiet, each state in words
// for assistive technology; in a vertical way the meta stands under the words and the line joins the circles, at
// every width; the running step of a way across says so by aria-current.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-steps-run.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

for (const width of [1440, 1024, 390])
  test(`${width} px: a run's steps go down with their state, words and time, joined by one line`, async () => {
    await withPage(width, async (page) => {
      const run = await page.evaluate(() => {
        const steps = [...document.querySelectorAll<HTMLElement>(".k2-steps[data-vertical] > .k2-step")];
        return steps.map((step, index) => {
          const mark = step.querySelector<HTMLElement>(".k2-step-mark")!.getBoundingClientRect();
          const label = step.querySelector<HTMLElement>(".k2-step-label")!.getBoundingClientRect();
          const meta = step.querySelector<HTMLElement>(".k2-t-meta")?.getBoundingClientRect();
          const next = steps[index + 1]?.querySelector<HTMLElement>(".k2-step-mark")?.getBoundingClientRect();
          const line = getComputedStyle(step, "::before");
          const lineBottom = mark.bottom + Number.parseFloat(line.height);
          return {
            icon: step.querySelector(".k2-step-mark .k2-icon")?.getAttribute("data-name") ?? null,
            word: step.querySelector(".k2-step-mark")!.getAttribute("aria-label"),
            // the words stand beside the circle, the meta under the words
            beside: label.left >= mark.right && Math.abs(label.top - mark.top) <= 2,
            under: meta ? meta.top >= label.bottom - 1 && Math.abs(meta.left - label.left) <= 1 : null,
            // the line reaches the next circle
            joins: next ? Math.abs(lineBottom - next.top) <= 1 : line.display === "none",
          };
        });
      });
      expect(run).toEqual([
        { icon: "check", word: "Erledigt", beside: true, under: true, joins: true },
        { icon: "check", word: "Erledigt", beside: true, under: true, joins: true },
        { icon: "x", word: "Fehlgeschlagen", beside: true, under: true, joins: true },
        { icon: "minus", word: "Übersprungen", beside: true, under: null, joins: true },
      ]);
      // the failed mark is red, its words in the ink of the text
      const failed = await page
        .locator(".k2-step[data-state='failed'] > .k2-step-mark")
        .evaluate((mark) => getComputedStyle(mark).backgroundColor);
      expect(failed).toBe("rgb(185, 28, 28)");
      // the running step of the way across
      await expect(page.locator("[aria-current='step']").textContent()).resolves.toContain("Rechnung");
      await expect(page.getByRole("img", { name: "Kommt noch" }).count()).resolves.toBe(1);
      await expect(page.getByRole("img", { name: "Läuft" }).count()).resolves.toBe(1);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
