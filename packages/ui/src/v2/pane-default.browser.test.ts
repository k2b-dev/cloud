import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-pane-default.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`${width}: a default detail keeps the phone list until explicitly opened, and Back restores it`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body><div id="root" class="k2-ui"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      const list = page.locator('[data-k2-part="Pane"][aria-label="Liste"]');
      const detail = page.locator('[data-k2-part="Pane"][aria-label="Version 4"]');
      const split = page.locator('[data-k2-part="Pane.Split"]');
      await settled(page);
      await list.waitFor({ state: "visible" });
      await detail.waitFor({ state: width === 1440 ? "visible" : "hidden" });
      expect(await split.getAttribute("data-detail-open")).toBeNull();
      expect(await detail.getAttribute("data-detail-default")).toBe("");
      await page.getByRole("button", { name: "Liste speichern" }).waitFor({ state: "visible" });
      if (width === 390) {
        await page.getByRole("button", { name: "Version speichern" }).waitFor({ state: "hidden" });
        await page.locator('.k2-ws-main > [data-slot="head"]').waitFor({ state: "visible" });
        // A hidden preview must not take the last visible column's space above its fixed footer.
        const room = await list.locator(":scope > .k2-scroll").evaluate((scroll) => {
          const spacer = getComputedStyle(scroll, "::after");
          return { content: spacer.content, height: Number.parseFloat(spacer.height) };
        });
        expect(room.content).toBe('""');
        expect(room.height).toBeGreaterThanOrEqual(64);
      }
      await page.getByRole("button", { name: "Version öffnen" }).click();
      await settled(page);
      await detail.waitFor({ state: "visible" });
      await list.waitFor({ state: width === 1440 ? "visible" : "hidden" });
      expect(await detail.getAttribute("data-detail-default")).toBeNull();
      expect(await split.getAttribute("data-detail-open")).toBe("");
      if (width === 390) {
        await page.getByRole("button", { name: "Liste speichern" }).waitFor({ state: "hidden" });
        await page.getByRole("button", { name: "Version speichern" }).waitFor({ state: "visible" });
        await page.getByRole("link", { name: "Zur Liste" }).click();
        await settled(page);
        await list.waitFor({ state: "visible" });
        await detail.waitFor({ state: "hidden" });
        expect(await split.getAttribute("data-detail-open")).toBeNull();
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
