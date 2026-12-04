import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-notice-tones.client";
import { measureV2Layout } from "./testing";

// Every tone of a notice (Notice tone, test/v2-notice-tones.client.tsx), as a band, a titled band and a card: the words
// are the row's type in every tone, so a warning or an error reads as large as a note, and an untitled band keeps its
// sign beside the first line of its words.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-notice-tones.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  test(`${width} px: a notice's words are one size in every tone, with a title and without`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1600 } });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      const found = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.font = "var(--k2-t-row)";
        document.querySelector(".k2-pane")!.append(probe);
        const row = `${getComputedStyle(probe).fontSize} ${getComputedStyle(probe).lineHeight}`;
        probe.remove();
        return {
          row,
          notices: [...document.querySelectorAll<HTMLElement>(".k2-notice")].map((notice) => {
            const words = notice.querySelector<HTMLElement>(".k2-notice-text")!;
            const style = getComputedStyle(words);
            const sign = notice.querySelector(":scope > .k2-icon")!.getBoundingClientRect();
            const top = words.getBoundingClientRect().top;
            return {
              kind: `${notice.dataset.tone}${notice.hasAttribute("data-inset") ? " card" : notice.hasAttribute("data-title") ? " titled" : ""}`,
              words: `${style.fontSize} ${style.lineHeight}`,
              // an untitled band's sign stands beside the first line of its words
              offset: notice.hasAttribute("data-title")
                ? 0
                : Math.abs(sign.top + sign.height / 2 - (top + Number.parseFloat(style.lineHeight) / 2)),
            };
          }),
        };
      });
      expect(found.notices).toHaveLength(15);
      expect(found.notices.map(({ kind, words }) => `${kind}: ${words}`)).toEqual(found.notices.map(({ kind }) => `${kind}: ${found.row}`));
      for (const notice of found.notices) expect(notice.offset).toBeLessThanOrEqual(0.5);
      expect((await measureV2Layout(page)).problems).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20_000);
