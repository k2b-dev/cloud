import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-field-reserve"), serverMarkup("../v2-field-reserve")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1024, 390])
  test(`at ${width} px an error that replaces a field's hint keeps the hint's room, so nothing under the field moves`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = pageErrors(page);
    try {
      await page.route("http://field-reserve.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path !== "/"
          ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
          : route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
            });
      });
      await page.goto("http://field-reserve.test/");
      await page.addScriptTag({ content: bundle });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      const fields = await page.locator(".k2-field").evaluateAll((all) =>
        all.map((field) => {
          const message = field.querySelector(".k2-field-message")!;
          return {
            height: field.getBoundingClientRect().height,
            text: message.textContent,
            role: message.getAttribute("role"),
            held: getComputedStyle(message, "::before").visibility,
          };
        }),
      );
      const [hinted, failed, bare] = fields;
      // the error stands in the hint's place and takes its room; its words are the whole message, said as an alert
      expect(failed!.height).toBe(hinted!.height);
      expect(failed!.text).toBe("Nicht gespeichert.");
      expect(failed!.role).toBe("alert");
      expect(failed!.held).toBe("hidden");
      // without a hint the error takes only its own line
      expect(bare!.height).toBeLessThan(hinted!.height);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
    // one page load and one read: 0.39 to 1.08 s on the test VM in Chromium and WebKit, so ten seconds leave room for a
    // busy machine without hiding a hang
  }, 10_000);
