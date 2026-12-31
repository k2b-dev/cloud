import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Css } from "../scripts/v2-island-css";
import { launchBrowser, pageErrors, settled } from "./browser";
import { bundleV2Entry } from "./v2-bundle";
import type { CellsLook } from "./v2-cell-actions.fixture";
import { withoutRelativeColours } from "./without-relative";

export type OpenOptions = {
  width?: number;
  height?: number;
  theme?: "light" | "dark";
  app?: string;
  scale?: number;
  touch?: boolean;
  motion?: boolean;
  /** `false`: the sheet as a browser without relative colours reads it. */
  relative?: boolean;
  /** Stops the page's clock, so a test says itself how much time passes between two presses. */
  still?: boolean;
};

/** The pages of both suites of actions in cells: the server's picture first, `live` hydrates it. */
export const cellPages = async () => {
  const temp = mkdtempSync(join(tmpdir(), "k2-cell-actions-"));
  const css = shippedV2Css(readFileSync(resolve(import.meta.dir, "../src/v2/v2.css"), "utf8"));
  const plain = withoutRelativeColours(css).sheet;
  const dist = resolve(import.meta.dir, "../dist");
  const file = join(temp, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-cell-actions.server.tsx", "ssr"));
  const { render }: typeof import("./v2-cell-actions.server") = await import(file);
  const [client, browser]: [string, Browser] = await Promise.all([bundleV2Entry("v2-cell-actions.client.tsx", "dom"), launchBrowser()]);

  const open = async (
    look: CellsLook,
    {
      width = 1440,
      height = 520,
      theme = "light",
      app = "#0f766e",
      scale = 1,
      touch = false,
      motion = false,
      relative = true,
      still = false,
    }: OpenOptions = {},
  ) => {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: scale,
      hasTouch: touch,
      isMobile: touch,
      reducedMotion: motion ? "no-preference" : "reduce",
    });
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    await page.route("http://cells.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
      const { html, script } = render(look);
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="${look.locale ?? "en"}" class="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${relative ? css : plain}</style><style>html, body { margin: 0; height: 100%; } body { --k2-app: ${app}; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root">${html}</div><script>window.__cellActions = ${JSON.stringify({ look, log: [] })}</script></body></html>`,
      });
    });
    if (still) await page.clock.install({ time: new Date("2026-03-02T09:00:00Z") });
    await page.goto("http://cells.test/");
    await page.mouse.move(width - 1, height - 1);
    await settled(page);
    const live = async () => {
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      if (still) await page.clock.pauseAt(new Date("2026-03-02T10:00:00Z"));
    };
    return { page, errors, live };
  };
  const close = async () => {
    await browser.close();
    rmSync(temp, { recursive: true, force: true });
  };
  return { open, close };
};

export const row = (page: Page, name: string) => page.locator("table > tbody > tr").filter({ hasText: name }).first();
export const log = (page: Page) => page.evaluate(() => [...window.__cellActions.log]);
