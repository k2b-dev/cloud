import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-selection-dialog.client";

// A SelectionBar in a Dialog (test/v2-selection-dialog.client.tsx): it measures the dialog it stands in, not the wide
// pane around the dialog, so the actions without room go into "…" and nothing in the bar lies over another part; and
// it stands in the dialog's body above its foot, over the rows of a long list, never over the foot's buttons.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
// the symbols' font, so the buttons have their width as in an app
const fonts = dirname(Bun.resolveSync("@tabler/icons-webfont/dist/tabler-icons.min.css", import.meta.dir));
const iconCss = readFileSync(join(fonts, "tabler-icons.min.css"), "utf8").replace(
  /src:url\("\.\/fonts\/tabler-icons\.woff2[^)]*\)/,
  `src:url(data:font/woff2;base64,${readFileSync(join(fonts, "fonts/tabler-icons.woff2")).toString("base64")})`,
);
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-selection-dialog.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, rows: number, run: (page: Page) => Promise<void>) => {
  const phone = width < 768;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${iconCss}</style><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((value) => Object.assign(window, { __k2Rows: value }), rows);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.locator(".k2-selbar[data-k2-fitted]").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

/** The bar's parts in sight, whether any two lie over each other or out of the bar, and the bar against the foot. */
const read = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(".k2-selbar")!;
    const dialog = bar.closest<HTMLElement>(".k2-dialog")!;
    // the foot's slot is no box of its own: its buttons are what the bar must not cover
    const foot = [...dialog.querySelectorAll<HTMLElement>(':scope > [data-slot="foot"] .k2-btn')];
    const body = dialog.querySelector<HTMLElement>(".k2-dialog-body")!;
    const box = bar.getBoundingClientRect();
    const parts = [
      ...bar.querySelectorAll<HTMLElement>(
        ".k2-selbar-count, .k2-selbar-item:not([data-folded]) > .k2-btn, .k2-selbar-more .k2-btn, .k2-selbar-clear",
      ),
    ].filter((part) => part.getClientRects().length > 0);
    const rects = parts.map((part) => part.getBoundingClientRect());
    const over = rects.some((one, at) =>
      rects.some((two, other) => other > at && one.left < two.right - 0.5 && two.left < one.right - 0.5),
    );
    const out = rects.some((rect) => rect.left < box.left - 0.5 || rect.right > box.right + 0.5);
    return {
      over,
      out,
      // all-forms: the folded actions are out of sight on purpose; their number is what is counted
      folded: bar.querySelectorAll(".k2-selbar-item[data-folded]").length,
      // the bar ends above the foot, inside the dialog's body, 12 px from its sides
      aboveFoot: foot.length > 0 && foot.every((button) => box.bottom <= button.getBoundingClientRect().top + 0.5),
      inBody: box.top >= body.getBoundingClientRect().top - 0.5,
      sides: [Math.round(box.left - dialog.getBoundingClientRect().left), Math.round(dialog.getBoundingClientRect().right - box.right)],
      inSight: box.bottom <= window.innerHeight,
    };
  });

for (const width of [1440, 390])
  test(`${width} px: in a dialog in a wide pane the bar measures the dialog, folds what has no room, and stands above the foot`, async () => {
    await withPage(width, 3, async (page) => {
      const found = await read(page);
      expect(found.over).toBe(false);
      expect(found.out).toBe(false);
      expect(found.aboveFoot).toBe(true);
      expect(found.inBody).toBe(true);
      expect(found.folded).toBeGreaterThan(0);
      if (width < 768) expect(found.sides).toEqual([12, 12]);
      else expect(found.sides[0]).toBeGreaterThanOrEqual(12);
      // what has no room is in "…"
      await page.locator(".k2-selbar-more .k2-btn").click();
      await page.getByRole("menuitem", { name: "Etikett erstellen" }).waitFor();
    });
  });

for (const width of [1440, 390])
  test(`${width} px: with a long list the bar stays in sight above the foot while the rows scroll under it`, async () => {
    await withPage(width, 40, async (page) => {
      const found = await read(page);
      expect(found.aboveFoot).toBe(true);
      expect(found.inSight).toBe(true);
      expect(found.over).toBe(false);
      // scrolled to the end, the last entry stands above the bar
      await page.locator(".k2-dialog-body").evaluate((body) => body.scrollTo({ top: body.scrollHeight }));
      await settled(page);
      const last = await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".k2-dialog-body .k2-row")];
        return rows.at(-1)!.getBoundingClientRect().bottom <= document.querySelector(".k2-selbar")!.getBoundingClientRect().top + 0.5;
      });
      expect(last).toBe(true);
    });
  });
