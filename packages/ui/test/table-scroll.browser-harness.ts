import { expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { pageErrors, settled } from "./browser";
import { shippedV2Entry } from "./v2-bundle";
import type { TableScene } from "./v2-table-scroll.client";

/** The long table of one checkout: its script, its styles as applications get them, and the folder that holds its fonts once it is built. */
export type BuiltTable = { css: string; client: string; dist: string };

/** Builds the table with the sources, the packages and the styles of the checkout at `folder`. */
export const buildTable = async (folder: string): Promise<BuiltTable> => {
  const ui = resolve(folder, "packages/ui");
  const { shippedV2Css }: typeof import("../scripts/v2-island-css") = await import(resolve(ui, "scripts/v2-island-css.ts"));
  return {
    css: shippedV2Css(readFileSync(resolve(ui, "src/v2/v2.css"), "utf8")),
    client: await shippedV2Entry(resolve(ui, "test/v2-table-scroll.client.tsx")),
    dist: resolve(ui, "dist"),
  };
};

/** Opens the table in a page of its own. `style` stands behind the styles of the checkout. */
export const withTable = async (
  browser: Browser,
  { css, client, dist }: BuiltTable,
  scene: TableScene,
  run: (page: Page) => Promise<void>,
  style = "",
) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(30_000);
  const errors = pageErrors(page);
  try {
    await page.route("http://table.test/**", (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname !== "/") return route.fulfill({ path: resolve(dist, `.${pathname}`) });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}${style}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      });
    });
    await page.goto("http://table.test/");
    await page.evaluate((scene) => {
      window.__tableScene = scene;
    }, scene);
    await page.addScriptTag({ content: client });
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
