import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { measureV2Layout } from "./testing";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([
    launchBrowser(),
    demoBundle("../v2-field-overflow"),
    serverMarkup("../v2-field-overflow"),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390]) {
  test(`at ${width} px long field labels and the public form bar keep their full names without overlap`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const errors = pageErrors(page);
    try {
      await page.route("http://field-overflow.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path !== "/"
          ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
          : route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
            });
      });
      await page.goto("http://field-overflow.test/");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      for (const mounted of [false, true]) {
        if (mounted) {
          await page.addScriptTag({ content: bundle });
          await page.waitForFunction(() => window.__mounted === true);
          await settled(page);
        }
        const labels = await page.locator(".k2-field-label").evaluateAll((elements) =>
          elements.map((label) => {
            const box = label.getBoundingClientRect();
            const field = label.closest(".k2-field")!;
            const parent = field.getBoundingClientRect();
            const control = field.querySelector(".k2-input")!.getBoundingClientRect();
            const text = label.querySelector(".k2-field-name") ?? label;
            const style = getComputedStyle(text);
            const neighbour = field.nextElementSibling?.getBoundingClientRect();
            const separate = !neighbour || neighbour.top >= parent.bottom - 0.5 || box.right <= neighbour.left + 0.5;
            return {
              inside: box.left >= parent.left && box.right <= parent.right + 0.5 && separate,
              clear: box.bottom <= control.top + 0.5 || box.right <= control.left + 0.5,
              whole: text.scrollWidth <= text.clientWidth || style.textOverflow === "ellipsis" || Number(style.webkitLineClamp) > 0,
              height: box.height,
              line: Number.parseFloat(style.lineHeight),
              short: label.textContent === "Name" || label.textContent === "Sprache",
            };
          }),
        );
        expect(labels.every((label) => label.inside && label.clear && label.whole)).toBe(true);
        for (const label of labels) {
          expect(label.height).toBeLessThanOrEqual(label.line * 2 + 0.5);
          if (label.short) expect(label.height).toBe(20);
        }
        for (const name of ["first", "second", "action", "setting", "setting-action"]) {
          const input = page.locator(`input[name="${name}"]`);
          expect(
            await page
              .getByRole("textbox", { name: "W".repeat(60) + (["first", "setting-action"].includes(name) ? " *" : ""), exact: true })
              .and(input)
              .count(),
          ).toBe(1);
          expect(
            await input.locator("xpath=ancestor::div[contains(@class,'k2-field')]").locator(".k2-field-label").getAttribute("title"),
          ).toBe("W".repeat(60));
        }
        expect(await page.locator("body").textContent()).not.toContain("[object Object]");
        expect(await page.content()).not.toContain("[object Object]");
        const title = page.locator(".k2-bar-start .k2-text");
        expect(await title.getAttribute("title")).toBe("W".repeat(120));
        expect(await title.textContent()).toBe("W".repeat(120));
        expect(
          await title.evaluate((element) => {
            const style = getComputedStyle(element);
            const box = element.getBoundingClientRect();
            const end = element.closest(".k2-bar")!.querySelector(".k2-bar-end")!.getBoundingClientRect();
            return style.textOverflow === "ellipsis" && style.whiteSpace === "nowrap" && box.right <= end.left + 0.5;
          }),
        ).toBe(true);
        expect((await measureV2Layout(page)).problems).toEqual([]);
        // A short label beside a two-line one keeps its own single line.
        const mixed = page.locator(".k2-frow").first().locator(".k2-field-label").first();
        await mixed.locator(".k2-field-name").evaluate((element) => {
          element.textContent = "Name";
        });
        expect(await mixed.evaluate((element) => element.getBoundingClientRect().height)).toBe(20);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);
}
