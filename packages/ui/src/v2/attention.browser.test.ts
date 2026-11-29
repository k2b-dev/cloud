import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-attention.client";
import { bundleV2Entry } from "../../test/v2-bundle";
import { measureV2Layout } from "./testing";

// What needs a look (Attention, test/v2-attention.client.tsx): each entry a link with a dot, its words in the colour
// of its state, a quiet detail and "›"; on a wide screen they flow side by side, on the phone one per line, cut with
// "…" at its end.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-attention.client.tsx", "dom"), launchBrowser()]);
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
  test(`${width} px: each entry a link with its dot, toned words, quiet detail and way; side by side or one per line`, async () => {
    await withPage(width, async (page) => {
      const list = page.getByRole("list", { name: "Braucht einen Blick" });
      expect(await list.getByRole("link").count()).toBe(5);
      expect(await list.getByRole("link", { name: /^1 App offline/ }).getAttribute("href")).toBe("#apps");
      const entries = await list.evaluate((element) =>
        [...element.querySelectorAll<HTMLElement>(".k2-attn-item")].map((item) => {
          const words = item.querySelector<HTMLElement>(".k2-attn-label")!;
          const box = item.getBoundingClientRect();
          return {
            top: Math.round(box.top),
            right: Math.round(box.right),
            weight: getComputedStyle(words).fontWeight,
            ink: getComputedStyle(words).color,
            dot: getComputedStyle(item.querySelector(".k2-dot")!).backgroundColor,
            quiet: item.querySelector(".k2-attn-detail") ? getComputedStyle(item.querySelector(".k2-attn-detail")!).color : null,
          };
        }),
      );
      // the words in the state's ink, bold; a state is never a colour alone
      expect(new Set(entries.map((entry) => entry.weight))).toEqual(new Set(["600"]));
      // a band of its own: one line under it
      expect(await list.evaluate((element) => getComputedStyle(element).borderBottomWidth)).toBe("1px");
      expect(entries[0]!.ink).not.toBe(entries[2]!.ink);
      expect(entries[0]!.quiet).not.toBe(entries[0]!.ink);
      const lines = new Set(entries.map((entry) => entry.top)).size;
      if (width === 390) {
        // one per line, none wider than the column
        expect(lines).toBe(5);
        const right = await page.evaluate(() => document.querySelector(".k2-pane")!.getBoundingClientRect().right);
        for (const entry of entries) expect(entry.right).toBeLessThanOrEqual(Math.round(right));
      } else expect(lines).toBeLessThan(5);
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);
