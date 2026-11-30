import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-nav-face.client";
import { measureV2Layout } from "./testing";

// A person's place in the sidebar (test/v2-nav-face.client.tsx): their face of 20 px in the place of the symbol, on
// the same line and edge as the symbols of the other places, named by the entry's words alone.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-nav-face.client.tsx", "dom"), launchBrowser()]);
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

for (const width of [1440, 1024])
  test(`${width} px: a person's place leads with their face of 20 px, on the edge of the other symbols`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const [place, person] = [...document.querySelectorAll<HTMLElement>(".k2-ws-side .k2-ni")];
        const symbol = place!.querySelector(".k2-icon")!.getBoundingClientRect();
        const face = person!.querySelector(".k2-av")!.getBoundingClientRect();
        return {
          name: person!.querySelector(".k2-ni-name")?.textContent,
          size: `${Math.round(face.width)}x${Math.round(face.height)}`,
          centre: Math.abs(symbol.left + symbol.width / 2 - (face.left + face.width / 2)) <= 2,
          hidden: person!.querySelector(".k2-av")!.getAttribute("aria-hidden"),
        };
      });
      expect(found).toEqual({ name: "Mira Solberg", size: "20x20", centre: true, hidden: "true" });
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

test("390 px: the sidebar is away on the phone; the page stands without it", async () => {
  await withPage(390, async (page) => {
    expect((await measureV2Layout(page)).problems).toEqual([]);
  });
}, 20_000);
