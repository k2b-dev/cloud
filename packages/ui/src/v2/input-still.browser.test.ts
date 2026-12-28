import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), demoBundle("../v2-input-still")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`${width} px: a still text field keeps its line and scrolls inside, while another one grows`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: bundle });
      const field = (name: string) => page.getByRole("textbox", { name });
      await field("Name").waitFor();
      await settled(page);
      const height = async (name: string) => (await field(name).boundingBox())!.height;
      const words = Array.from({ length: 6 }, (_, index) => `Line ${index + 1}`).join("\n");
      // before a word both are one line high
      const [grows, still] = [await height("Grows"), await height("Still")];
      expect(still).toBe(grows);
      const below = (await field("Name").boundingBox())!.y;
      await field("Still").fill(words);
      await settled(page);
      expect(await height("Still")).toBe(still);
      expect((await field("Name").boundingBox())!.y).toBe(below);
      expect(await field("Still").evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
      await field("Grows").fill(words);
      await settled(page);
      expect(await height("Grows")).toBeGreaterThan(grows * 2);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20_000);
