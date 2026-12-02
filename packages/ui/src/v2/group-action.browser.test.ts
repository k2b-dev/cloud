import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { GroupActionFixture } = await import("../../test/v2-group-action.fixture");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const grid of [false, true])
    test(`${width}, grid=${grid}: list and table group actions keep the head's rhythm, name and keyboard path`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        const markup = renderToString(() => createComponent(GroupActionFixture, { grid }));
        await page.route("http://k2-group-action.test/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}.frame{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div class="frame">${markup}</div></body></html>`,
          });
        });
        await page.goto("http://k2-group-action.test/");
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        await settled(page);
        for (const [label, hash] of [
          ["Show people", "#people"],
          ["Show workshops", "#workshops"],
        ] as const) {
          const action = page.getByRole("link", { name: label, exact: true });
          expect(await action.count()).toBe(1);
          await action.waitFor({ state: "visible" });
          const geometry = await action.evaluate((action) => {
            if (!(action instanceof HTMLElement)) throw new Error("Expected a group action control");
            const box = action.getBoundingClientRect();
            const countElement = action.previousElementSibling!;
            const count = countElement.getBoundingClientRect();
            const baseline = (element: Element) => {
              const marker = document.createElement("i");
              marker.style.cssText = "display:inline-block;width:0;height:0;padding:0;border:0;vertical-align:baseline";
              element.append(marker);
              const y = marker.getBoundingClientRect().top;
              marker.remove();
              return y;
            };
            const head = action.closest(".k2-list-group, .k2-group-row, .k2-bar")!;
            const before = head.getBoundingClientRect().height;
            const style = getComputedStyle(action);
            const result = {
              height: box.height,
              gap: box.left - count.right,
              font: style.fontSize,
              variant: action.getAttribute("data-variant"),
              head: before,
              baselineGap: baseline(action.querySelector(".k2-btn-label")!) - baseline(countElement),
            };
            const display = action.style.display;
            action.style.display = "none";
            const without = head.getBoundingClientRect().height;
            action.style.display = display;
            return { ...result, without };
          });
          expect(geometry.height).toBe(28);
          expect(geometry.font).toBe("12px");
          expect(geometry.variant).toBe("text");
          expect(geometry.gap).toBeGreaterThanOrEqual(4);
          expect(geometry.gap).toBeLessThanOrEqual(8);
          expect(geometry.head).toBe(geometry.without);
          expect(Math.abs(geometry.baselineGap)).toBeLessThanOrEqual(0.5);
          if (label === "Show workshops") {
            const rhythm = await action.evaluate((element) => {
              const head = element.closest("td, .k2-bar")!;
              const style = getComputedStyle(head);
              const height = head.getBoundingClientRect().height;
              const display = element.style.display;
              element.style.display = "none";
              const without = head.getBoundingClientRect().height;
              element.style.display = display;
              return { height, without, above: style.paddingTop, below: style.paddingBottom };
            });
            expect(rhythm).toEqual({ height: 43, without: 43, above: "16px", below: "6px" });
          }
          // Each case starts without a hash, so the previous case's fragment cannot stand in for this one's. Playwright's
          // page.url() follows navigation events and can trail a same-document jump, so read the document's own hash once
          // it has become this case's (seen on CI: "#people" still reported after Enter on "Show workshops").
          await page.evaluate(() => history.replaceState(null, "", location.pathname + location.search));
          await page.keyboard.press("Tab");
          expect(await action.evaluate((element) => element === document.activeElement)).toBe(true);
          await page.keyboard.press("Enter");
          await page.waitForFunction((expected) => location.hash === expected, hash);
          expect(await page.evaluate(() => location.hash)).toBe(hash);
        }
      } finally {
        await page.close();
      }
    });
