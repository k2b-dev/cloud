import { afterAll, beforeAll, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
const dir = process.env.PICS!;
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-unsaved-dialog.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => void (await browser?.close()));
const scenes = [
  ...[1440, 390].flatMap((width) => [
    ...[0, 1, 12, 1000, -1].map((count) => ({ width, count, name: `page-${width}-${count}`, setup: { page: true, rows: 12 }, dark: false })),
    ...[0, 1, 12, 1000, -1].map((count) => ({ width, count, name: `dialog-${width}-${count}`, setup: { rows: 6 }, dark: false })),
  ]),
  { width: 1440, count: 12, name: "dialog-dark-1440", setup: { rows: 6, show: true }, dark: true },
  { width: 390, count: -1, name: "dialog-dark-390-failed", setup: { rows: 6 }, dark: true },
  { width: 1440, count: 12, name: "dialog-en-1440", setup: { rows: 6, show: true, locale: "en" }, dark: false },
  { width: 390, count: 12, name: "dialog-en-390", setup: { rows: 6, show: true, locale: "en" }, dark: false },
] as const;
test("pictures", async () => {
  for (const { width, count, name, setup, dark } of scenes) {
    const touch = width === 390;
    const context = await browser.newContext({ viewport: { width, height: touch ? 844 : 900 }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce", colorScheme: dark ? "dark" : "light" });
    const page = await context.newPage();
    await page.route("http://pics.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return path !== "/"
        ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
        : route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="de" class="${dark ? "dark" : ""}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
          });
    });
    await page.goto("http://pics.test/");
    await page.evaluate((value) => { window.__k2Setup = value as never; }, setup);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await settled(page);
    await page.evaluate((n) => window.__k2Line!.count(n < 0 ? 12 : n), count);
    await settled(page);
    if (count < 0) {
      await page.evaluate(() => window.__k2Line!.refuse("Der Server nimmt gerade keine Änderungen an. Bitte versuche es in einer Minute noch einmal."));
      await page.locator('.k2-btn[data-variant="primary"]').click();
      await page.locator(".k2-unsaved-why").waitFor();
      await page.mouse.move(2, 2);
      await settled(page);
    }
    await page.screenshot({ path: `${dir}/${browserName}-${name}.png`, scale: "css" });
    await context.close();
  }
}, 180_000);
