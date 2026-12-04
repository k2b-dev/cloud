// Local screenshot helper (never committed): SHOT_ENTRY=v2-x.client.tsx SHOT_NAME=x [SHOT_CLICK=button name]
// [SHOT_EVAL=js] [SHOT_WIDTHS=1440,390] bun test src/v2/zz-shots.shot.test.ts → packages/ui/shots-out/<name>-<width>.png
import { afterAll, beforeAll, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const entry = process.env.SHOT_ENTRY!;
const name = process.env.SHOT_NAME ?? entry.replace(/\..*$/, "");
const widths = (process.env.SHOT_WIDTHS ?? "1440,390").split(",").map(Number);
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const out = resolve(import.meta.dir, "../../shots-out");
const height = Number(process.env.SHOT_HEIGHT ?? 800);
mkdirSync(out, { recursive: true });

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry(entry, "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of widths)
  test(`${name} ${width}`, async () => {
    const phone = width < 768;
    const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, colorScheme: "light" });
    const page = await context.newPage();
    await page.route("http://k2-shot.test/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      });
    });
    await page.goto("http://k2-shot.test/");
    if (process.env.SHOT_PRE) await page.evaluate(process.env.SHOT_PRE);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await settled(page);
    if (process.env.SHOT_EVAL) await page.evaluate(process.env.SHOT_EVAL);
    if (process.env.SHOT_CLICK) await page.getByRole("button", { name: process.env.SHOT_CLICK, exact: true }).first().click();
    if (process.env.SHOT_FOCUS) await page.getByRole("button", { name: process.env.SHOT_FOCUS, exact: true }).first().focus();
    await settled(page);
    await page.waitForTimeout(400);
    await page.screenshot({ path: resolve(out, `${name}-${width}.png`) });
    await context.close();
  }, 30_000);

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}
