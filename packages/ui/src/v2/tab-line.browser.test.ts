import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type { Case } from "../../test/v2-tab-line.client";
import { heights, textEdge } from "./tokens";

// Tabs stand close to their line and a row of filters has as much room above it as beside it (approved 06.12.,
// "kopf-reiter" v2): in every bar of tabs the words stand 9 px over the mark's place (its 2 px), name and count on one
// baseline, a symbol on the middle of the words' line, a name beside the tabs on their baseline; a FilterBar in a row
// of its own starts its first control the edge below its top, as far as from its start; a FilterBar that is its list's
// status row keeps the status row's 52 px. In the real fonts (Onest, Tabler) the shipped package serves.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-tab-line.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, which: Case, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.route("http://tab-line.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      });
    });
    await page.goto("http://tab-line.test/");
    await page.addScriptTag({ content: `window.__k2TabLine = ${JSON.stringify(which)};` });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Each tab in sight: where its words' baseline, its count's baseline, its words' line and its symbols stand, from its bottom edge. */
const tabs = (page: Page) =>
  page.evaluate(() => {
    // a zero-height mark on the baseline of the words it follows
    const baseline = (host: Element, before: Node | null) => {
      const mark = document.createElement("span");
      mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
      host.insertBefore(mark, before);
      const y = mark.getBoundingClientRect().bottom;
      mark.remove();
      return y;
    };
    return [...document.querySelectorAll<HTMLElement>(".k2-tab")]
      .filter((tab) => tab.getBoundingClientRect().width > 0 && !tab.hasAttribute("data-overflow"))
      .map((tab) => {
        const bottom = tab.getBoundingClientRect().bottom;
        const words = [...tab.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
        if (!words) throw new Error(`tab without words: ${tab.textContent}`);
        // the words as a flex item of their own, as the browser lays them out: their line is the item's box
        const line = document.createElement("span");
        tab.insertBefore(line, words);
        line.append(words);
        const lineBox = line.getBoundingClientRect();
        const label = baseline(line, null);
        tab.insertBefore(words, line);
        line.remove();
        const count = tab.querySelector(".k2-tab-count");
        const symbols = [...tab.querySelectorAll(":scope > .k2-icon, :scope > [data-end]")].map((symbol) => {
          const box = symbol.getBoundingClientRect();
          return Math.round((box.top + box.height / 2 - (lineBox.top + lineBox.height / 2)) * 10) / 10;
        });
        return {
          name: words.textContent?.trim(),
          lineToBottom: Math.round((bottom - lineBox.bottom) * 10) / 10,
          countOff: count ? Math.round((baseline(count, null) - label) * 10) / 10 : 0,
          symbols,
          label,
        };
      });
  });

/** The FilterBar: its first control's room above and beside it, and its height. */
const filters = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector(".k2-fbar")!.getBoundingClientRect();
    // the first control in sight (on the phone the statements fold into one button)
    const first = [...document.querySelectorAll(".k2-fbar-flow > *, .k2-fbar .k2-btn")]
      .map((control) => control.getBoundingClientRect())
      .filter((box) => box.width > 0)
      .sort((a, b) => a.top - b.top || a.left - b.left)[0]!;
    return { above: Math.round(first.top - bar.top), beside: Math.round(first.left - bar.left), height: Math.round(bar.height) };
  });

describe.each([1440, 390])("%i px", (width) => {
  const edge = width < textEdge.phoneBelow ? textEdge.phone : textEdge.wide;

  test.each(["head", "tabsHead", "record", "titled"] as const)(
    "%s: the words stand 9 px over the mark, name and count on one baseline",
    async (which) => {
      await withPage(width, which, async (page) => {
        const found = await tabs(page);
        expect(found.length).toBeGreaterThan(1);
        for (const tab of found) {
          // 9 px of room and the mark's 2 px
          expect({ tab: tab.name, lineToBottom: tab.lineToBottom }).toEqual({ tab: tab.name, lineToBottom: 11 });
          expect({ tab: tab.name, count: Math.abs(tab.countOff) <= 0.5 }).toEqual({ tab: tab.name, count: true });
          // a symbol on the middle of the words' line
          for (const off of tab.symbols) expect({ tab: tab.name, symbol: Math.abs(off) <= 0.5 }).toEqual({ tab: tab.name, symbol: true });
        }
        if (which === "titled" && width >= textEdge.phoneBelow) {
          const name = await page.evaluate(() => {
            const title = document.querySelector(".k2-inline > .k2-text")!;
            const mark = document.createElement("span");
            mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
            title.append(mark);
            const y = mark.getBoundingClientRect().bottom;
            mark.remove();
            return y;
          });
          expect(Math.abs(name - found[0]!.label)).toBeLessThanOrEqual(0.5);
        }
      });
    },
  );

  test.each(["head", "tabsHead", "status", "record"] as const)("%s: as much room above the filters as beside them", async (which) => {
    await withPage(width, which, async (page) => {
      expect(await filters(page)).toMatchObject({ above: edge, beside: edge });
    });
  });

  test("a FilterBar that is its list's status row keeps the status row's height", async () => {
    await withPage(width, "statusRow", async (page) => {
      expect((await filters(page)).height).toBe(heights.status);
    });
  });
});
