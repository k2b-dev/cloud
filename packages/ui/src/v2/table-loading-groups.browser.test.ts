import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-loading-groups.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const read = (page: Page) =>
  page.locator(".k2-table-scroll:visible, .k2-table-phone:visible").evaluate((place) => ({
    height: (place.querySelector("table") ?? place).getBoundingClientRect().height,
    groups: Array.from(place.querySelectorAll("tr[data-group], .k2-bar"), (head) => ({
      text: head.textContent,
      height: head.getBoundingClientRect().height,
      retained: head.hasAttribute("data-before"),
    })),
    rows: Array.from(place.querySelectorAll("tbody tr:not([data-group]), .k2-row"), (row) => row.getBoundingClientRect().height),
  }));

for (const width of [1440, 390])
  for (const virtual of [false, true])
    for (const plain of [false, true])
      test(`${width}, virtual=${virtual}, ${plain ? "ungrouped" : "grouped"}: a later table load preserves its heads and the result height`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
        const errors = pageErrors(page);
        try {
          await page.route("http://table-loading-groups.test/**", async (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
            return route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
            });
          });
          const query = new URLSearchParams({ ...(plain ? { plain: "" } : {}), ...(virtual ? { virtual: "" } : {}) });
          await page.goto(`http://table-loading-groups.test/?${query}`);
          await page.addScriptTag({ content: client });
          await settled(page);
          await page.locator("tr[data-group], .k2-table-phone .k2-bar").evaluateAll((heads) => {
            for (const head of heads) head.setAttribute("data-before", "");
          });
          const loadingRows = page.locator(width === 1440 ? ".k2-table-scroll tr[data-loading]" : ".k2-table-phone .k2-skel");
          const loaded = await read(page);
          await page.getByRole("button", { name: "Toggle loading" }).click();
          await settled(page);
          const loading = await read(page);
          console.info(JSON.stringify({ engine: browserName, width, example: "table-groups", loaded, loading }));
          expect((await page.getByRole("status").allTextContents()).filter(Boolean)).toHaveLength(1);
          expect(await loadingRows.count()).toBeGreaterThan(0);
          expect(loaded.groups).toHaveLength(plain ? 0 : 2);
          expect(loading.groups).toEqual(loaded.groups);
          expect(loading.height).toBe(loaded.height);
          expect(loading.rows).toHaveLength(loaded.rows.length);
          for (const [index, height] of loading.rows.entries()) expect(height).toBe(loaded.rows[index]!);
          const bars = await page
            .locator(".k2-table-scroll:visible .k2-skel, .k2-table-phone:visible .k2-skel")
            .evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().width));
          expect(bars.length).toBeGreaterThan(0);
          for (const width of bars) expect(width).toBeGreaterThan(0);
          await page.getByRole("button", { name: "Toggle loading" }).click();
          await settled(page);
          expect(await loadingRows.count()).toBe(0);
          expect(await read(page)).toEqual(loaded);
          // Separate events: a refetch supplies new rows before it clears loading.
          await page.getByRole("button", { name: "Toggle loading" }).click();
          await page.getByRole("button", { name: "Replace rows" }).click();
          await settled(page);
          expect(await loadingRows.count()).toBeGreaterThan(0);
          await page.getByRole("button", { name: "Toggle loading" }).click();
          await settled(page);
          expect(await loadingRows.count()).toBe(0);
          expect(
            await page
              .locator(".k2-table-scroll:visible, .k2-table-phone:visible")
              .getByText("Visitor guide revised", { exact: true })
              .count(),
          ).toBeGreaterThan(0);
          if (plain) {
            await page.getByRole("button", { name: "Toggle loading" }).click();
            await page.getByRole("button", { name: "Clear rows" }).click();
            await settled(page);
            expect(await loadingRows.count()).toBeGreaterThan(0);
            if (width === 390) {
              const phone = page.locator(".k2-table-phone");
              expect(await phone.locator('.k2-row[data-lines="2"]:visible').count()).toBe(3);
              expect(await phone.locator(".k2-row-time, .k2-row-marks").count()).toBe(0);
              await page.getByRole("button", { name: "Replace rows" }).click();
              await settled(page);
              expect(await phone.locator(".k2-row-time").count()).toBe(3);
              expect(await phone.locator(".k2-row-marks").count()).toBe(3);
            }
          }
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      });
