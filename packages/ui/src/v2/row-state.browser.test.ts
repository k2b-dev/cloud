import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-row-state.client";
import { measureV2Layout } from "./testing";

// Runs as rows (test/v2-row-state.client.tsx): each leads with the dot of its state, in its colour and named for
// assistive technology, in the lead's place, so its title starts where a symbol row's does; no tile is drawn.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-row-state.client.tsx", "dom"), launchBrowser()]);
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
  test(`${width} px: a run leads with the dot of its state where a symbol stands, named and without a tile`, async () => {
    await withPage(width, async (page) => {
      const rows = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-list > .k2-row")].map((row) => {
          const dot = row.querySelector<HTMLElement>(".k2-row-lead > .k2-dot");
          const box = dot?.getBoundingClientRect();
          const lead = row.querySelector<HTMLElement>(".k2-row-lead")!.getBoundingClientRect();
          return {
            status: dot?.getAttribute("data-status") ?? null,
            name: dot?.getAttribute("aria-label") ?? null,
            size: box ? Math.round(box.width) : null,
            // the dot stands in the middle of the lead's place
            centred: box ? Math.abs(box.left + box.width / 2 - (lead.left + lead.width / 2)) <= 1 : null,
            titleLeft: Math.round(row.querySelector<HTMLElement>(".k2-row-title")!.getBoundingClientRect().left),
            tile: getComputedStyle(row.querySelector(".k2-row-lead")!).backgroundColor !== "rgba(0, 0, 0, 0)",
          };
        }),
      );
      expect(rows.map(({ status, name, size, centred, tile }) => ({ status, name, size, centred, tile }))).toEqual([
        { status: "bad", name: "Fehlgeschlagen", size: 8, centred: true, tile: false },
        { status: "warn", name: "Wartet auf Prüfung", size: 8, centred: true, tile: false },
        { status: "ok", name: "Erfolgreich", size: 8, centred: true, tile: false },
        { status: "app", name: "Läuft", size: 8, centred: true, tile: false },
        { status: null, name: null, size: null, centred: null, tile: false },
      ]);
      expect(new Set(rows.map((row) => row.titleLeft)).size).toBe(1);
      await expect(page.getByRole("img", { name: "Fehlgeschlagen" }).count()).resolves.toBe(1);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
