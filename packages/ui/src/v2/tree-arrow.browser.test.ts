import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tree-arrow.client";

// The arrow of a tree stood beside the first line of a row with two lines, 18 px below its top, while the check box and
// the "…" stand in its middle.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tree-arrow.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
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

/** How far the middle of each arrow, and of the place a pointer hits it, stands from the middle of its row. */
const offsets = (page: Page) =>
  page.locator(".k2-tree-chev").evaluateAll((arrows) =>
    arrows.map((arrow) => {
      const row = arrow.closest("tr, .k2-row")!.getBoundingClientRect();
      const box = arrow.getBoundingClientRect();
      const middle = row.top + row.height / 2;
      const hit = document.elementFromPoint(box.left + box.width / 2, middle)?.closest(".k2-tree-chev") === arrow;
      return { off: Math.abs(box.top + box.height / 2 - middle), hit, height: row.height };
    }),
  );

test("the arrow of a tree stands in the middle of its row, in a table and in a list", async () => {
  await withPage(async (page) => {
    // a branch whose rows fail to load shows its symbol there too
    await page.locator("tr[data-tree-row]", { hasText: "Fotos" }).locator(".k2-tree-chev").click();
    await page.waitForFunction(() => document.querySelector(".k2-tree-chev[data-failed]") !== null);
    await settled(page);
    const all = await offsets(page);
    expect(all.filter((arrow) => arrow.height >= 48).length).toBeGreaterThanOrEqual(8);
    for (const arrow of all) {
      expect(arrow.off).toBeLessThanOrEqual(1);
      expect(arrow.hit).toBe(true);
    }
    // the elbow of the list's tree lines meets the arrow
    const elbow = await page
      .locator('.k2-list[role="tree"] > .k2-row[data-level="2"]')
      .evaluate((row) => getComputedStyle(row).getPropertyValue("--k2-tree-mid").trim());
    expect(elbow).toBe("50%");
  });
});
