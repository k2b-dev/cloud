import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-status-tabs.client";
import { measureV2Layout } from "./testing";
import { heights, textEdge } from "./tokens";

// Tabs in a pane's `status` start on the text edge, like the title of the section below them, whether they stand there
// alone, under a head or in a `Bar` (#4287: alone they stood on the pane's own edge). Their words stand in the middle
// between the head's line and the end of the tab, as in a head's `Bar`; before, they stuck to the head's line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-status-tabs.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const place of ["alone", "head", "scrolls", "bar"] as const)
  for (const width of [1440, 390])
    test(`${place}, ${width} px: tabs in a pane's status start on the text edge, their words centred`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: `window.__statusTabs = "${place}";` });
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        const left = await page.evaluate(() => {
          const start = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().left;
          const pane = start(".k2-pane");
          return { tabs: Math.round(start(".k2-tab") - pane), title: Math.round(start(".k2-sh > :first-child") - pane) };
        });
        const edge = width < textEdge.phoneBelow ? textEdge.phone : textEdge.wide;
        expect(left).toEqual({ tabs: edge, title: edge });
        const { height, off, above } = await page.evaluate(() => {
          const tab = document.querySelector(".k2-tab")!;
          const words = document.createRange();
          words.selectNodeContents(tab);
          const [box, text] = [tab.getBoundingClientRect(), words.getBoundingClientRect()];
          // a head that scrolls away holds its line (out of sight) and the full head: the lower one stands above the tabs
          const heads = [...document.querySelectorAll('[data-slot="head"] > *')].map((part) => part.getBoundingClientRect().bottom);
          return {
            height: box.height,
            off: Math.abs((text.top + text.bottom) / 2 - (box.top + box.bottom) / 2),
            above: heads.length === 0 ? 0 : Math.abs(box.top - Math.max(...heads)),
          };
        });
        // the tab starts at the head's line and is as high as tabs that are a head of their own, or as the bar around it
        expect(above).toBeLessThanOrEqual(0.5);
        expect(height).toBe(place === "bar" ? heights.bar : heights.tabs);
        expect(off).toBeLessThanOrEqual(1);
        expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
