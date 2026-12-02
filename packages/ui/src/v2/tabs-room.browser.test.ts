import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-tabs-room.client";
import { measureV2Layout } from "./testing";

// Tabs beside a filled bar end (test/v2-tabs-room.client.tsx, the group record of Accounts): a tab is never cut, and
// the open tab stays on its line. A tab without room hides whole, the first one too, and is an entry of "More"; an open
// tab that would hide takes the place of the last tab before it instead (at 430 px); where not even it has room beside
// "More" (at 390 px with the long end), "More" stands for it. Nothing of the tabs lies over the bar's end.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tabs-room.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [390, 430, 1440])
  for (const relations of [false, true])
    test(`${width} px, open tab ${relations ? "third" : "first"}: no tab is cut, the open tab stays, nothing lies over the end`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      page.setDefaultTimeout(2000);
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        if (relations)
          await page.evaluate(() => {
            window.__k2Relations = true;
          });
        await page.addScriptTag({ content: client });
        await page.waitForFunction(() => window.__k2Mounted === true);
        await settled(page);
        const head = await page.evaluate(() => {
          const nav = document.querySelector(".k2-tabs-nav")!;
          const row = nav.querySelector(".k2-tabs")!.getBoundingClientRect();
          const end = document.querySelector(".k2-bar-end")!.getBoundingClientRect();
          const tabs = [...nav.querySelectorAll<HTMLElement>(".k2-tab")];
          const shown = tabs.filter((tab) => !tab.hasAttribute("data-overflow"));
          const name = (tab: Element) => tab.textContent?.replace(/\s+/g, "") ?? "";
          return {
            cut: shown
              .filter((tab) => {
                const box = tab.getBoundingClientRect();
                const inRow = !tab.closest(".k2-tabs") || (box.right <= row.right + 0.5 && box.top < row.bottom);
                return !inRow || tab.scrollWidth > tab.clientWidth + 1 || box.right > end.left + 0.5;
              })
              .map(name),
            open: tabs
              .filter((tab) => tab.getAttribute("aria-current") === "page")
              .map((tab) => [name(tab), tab.hasAttribute("data-overflow")]),
            shownTabs: shown.filter((tab) => !tab.hasAttribute("data-menu")).map(name),
            overEnd: nav.getBoundingClientRect().right > end.left + 0.5,
          };
        });
        expect(head.cut).toEqual([]);
        const open = relations ? "Relations" : "Members16";
        // from 430 px the open tab has room beside "More", so it stands on the line
        if (width >= 430) expect(head.open).toEqual([[open, false]]);
        // the open tab stays on its line; only where not even it has room beside "More" does "More" stand for it,
        // whole and marked as open, with no other tab before it
        if (head.open.some(([name, hidden]) => name === open && !hidden)) expect(head.open).toEqual([[open, false]]);
        else
          expect([head.shownTabs, head.open.filter(([, hidden]) => !hidden).map(([name]) => String(name).replace(/\+\d+$/, ""))]).toEqual([
            [],
            ["More"],
          ]);
        expect(head.overEnd).toBe(false);
        expect(
          (await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems.filter((problem) => problem.includes("k2-tab")),
        ).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
