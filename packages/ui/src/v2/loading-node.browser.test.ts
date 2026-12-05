import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-loading-node.client";

// A value that is a DOM node made once (a link a screen builds before it hands it over) stays where it is while Facts
// and Cells.Cell switch `loading` on, off and on again (#5710): it is held unseen under the bar, comes back in the same
// place, and the switch throws nothing. Before, the node stood in two branches and moving it between them threw a
// HierarchyRequestError that took the whole island down.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-loading-node.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page, errors: string[]) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page, errors);
  } finally {
    await page.close();
  }
};

/** Each node value: whether it is in the page once, seen, and where its box stands. */
const nodes = (page: Page) =>
  page.evaluate(() =>
    ["#kunde", "#offen"]
      .map((href) => document.querySelectorAll(`a[href="${href}"]`))
      .concat([document.querySelectorAll(".k2-cell-meta span:not([class])")])
      .map((found) => {
        const node = found[0] as HTMLElement | undefined;
        const box = node?.getBoundingClientRect();
        return {
          count: found.length,
          seen: node ? getComputedStyle(node).visibility === "visible" : false,
          at: box ? [Math.round(box.top), Math.round(box.left), Math.round(box.width)] : [],
        };
      }),
  );

test("a node value stays in its place while loading switches on, off and on again", async () => {
  await withPage(async (page, errors) => {
    const loaded = await nodes(page);
    expect(loaded.map(({ count, seen }) => [count, seen])).toEqual([
      [1, true],
      [1, true],
      [1, true],
    ]);
    for (const on of [true, false, true, false]) {
      await page.evaluate((value) => window.__k2NodeLoading?.(value), on);
      await settled(page);
      const now = await nodes(page);
      // the same nodes, once each, in the same boxes: unseen under the bar while loading, seen again after it
      expect(now.map(({ count, seen, at }) => [count, seen, at])).toEqual(loaded.map(({ at }) => [1, !on, at]));
      // nothing throws, so the island does not fall back to its error state
      expect(errors).toEqual([]);
      expect(await page.locator('[data-k2-part="Facts"]').count()).toBe(2);
      expect(await page.locator('[data-k2-part="Cells.Cell"]').count()).toBe(3);
    }
    // while loading, assistive technology hears "Wird geladen…" at each value and not the held link
    await page.evaluate(() => window.__k2NodeLoading?.(true));
    await settled(page);
    expect(await page.getByRole("link", { name: "Anna Roth" }).count()).toBe(0);
    expect(await page.locator(".k2-fact-value > .k2-hidden-text, .k2-cell-value > .k2-hidden-text").count()).toBe(6);
  });
});

/** The amount in Facts and in its Cell: what the held slot holds, whether it is seen, and the bar on it. */
const amounts = (page: Page) =>
  page.evaluate(() =>
    ["#betrag-fakten .k2-fact-value", "#betrag-zelle .k2-cell-value"].map((selector, index) => {
      const value = document.querySelector(selector);
      const held = value?.querySelector(":scope > .k2-held");
      const bar = value?.querySelector(":scope > .k2-skel");
      const link = held?.querySelector("a") ?? null;
      return {
        text: held?.textContent ?? null,
        // the very node the screen made, not a copy
        node: link === null ? "none" : link === window.__k2AmountNodes?.[index] ? "same" : "other",
        hidden: held?.getAttribute("aria-hidden") ?? null,
        seen: held ? getComputedStyle(held).visibility === "visible" : null,
        bar: bar ? (bar.hasAttribute("data-over") ? "over" : "line") : "none",
        said: value?.querySelector(":scope > .k2-hidden-text")?.textContent ?? null,
      };
    }),
  );

test("a value that changes while it loads, also to 0, null and undefined, is held unseen and comes back as it is then", async () => {
  await withPage(async (page, errors) => {
    // what each kind of value holds; a value that is there lies unseen under the bar, one that is not is a bar alone
    const shown = {
      node: { text: "1.240 €", node: "same" },
      text: { text: "980 €", node: "none" },
      zero: { text: "0", node: "none" },
      null: { text: "", node: "none" },
      undefined: { text: "", node: "none" },
    } as const;
    const holds = (kind: keyof typeof shown) => shown[kind].text !== "";
    const loadingAs = (kind: keyof typeof shown) =>
      [0, 1].map(() => ({
        ...shown[kind],
        hidden: holds(kind) ? "true" : null,
        seen: !holds(kind),
        bar: holds(kind) ? "over" : "line",
        said: "Wird geladen...",
      }));
    const loadedAs = (kind: keyof typeof shown) =>
      [0, 1].map(() => ({ ...shown[kind], hidden: null, seen: true, bar: "none", said: null }));
    const set = async (kind: keyof typeof shown) => {
      await page.evaluate((next) => window.__k2Amount?.(next), kind);
      await settled(page);
    };
    const load = async (on: boolean) => {
      await page.evaluate((value) => window.__k2NodeLoading?.(value), on);
      await settled(page);
    };
    expect(await amounts(page)).toEqual(loadedAs("node"));
    await load(true);
    expect(await amounts(page)).toEqual(loadingAs("node"));
    // while it loads the value changes: through 0, null and undefined, and back to the node it began with
    for (const kind of ["text", "zero", "null", "undefined", "node", "null", "zero", "node"] as const) {
      await set(kind);
      expect([kind, await amounts(page)]).toEqual([kind, loadingAs(kind)]);
    }
    // each kind comes back seen as it is when the loading ends, and is held again when it starts once more
    for (const kind of ["zero", "null", "undefined", "text", "node"] as const) {
      await set(kind);
      await load(false);
      expect([kind, await amounts(page)]).toEqual([kind, loadedAs(kind)]);
      await load(true);
      expect([kind, await amounts(page)]).toEqual([kind, loadingAs(kind)]);
    }
    await load(false);
    expect(await amounts(page)).toEqual(loadedAs("node"));
    expect(await page.locator('a[href^="#betrag"]').count()).toBe(2);
    expect(errors).toEqual([]);
  });
});
