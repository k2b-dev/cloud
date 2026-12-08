import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors } from "../test/browser";
import { recordResizeObservers } from "./resize-observers";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("resize provenance records the native loop and keeps the page error, also after navigation", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors = pageErrors(page);
    await recordResizeObservers(page);
    await page.route("https://resize.example.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><div id="sample" style="width:100px;height:20px;padding:4px;border:2px solid;transform:scale(1.5)"></div>',
      }),
    );
    for (const path of ["first", "second"]) {
      await page.goto(`https://resize.example.test/${path}`);
      const summary = page.waitForEvent("console", (message) => message.text().startsWith('[resize-observer-evidence] {"kind":"error"'));
      const evidence = page.waitForEvent("console", (message) =>
        message.text().startsWith('[resize-observer-evidence] {"kind":"observer"'),
      );
      // Chromium dispatches window.error for native resize loops without a Playwright pageerror.
      const failure = browserName === "webkit" ? page.waitForEvent("pageerror") : undefined;
      // settled: native resize delivery and its error are the subject; install the read guards before either occurs.
      const earlyReads = await page.evaluate((disconnect) => {
        const sample = document.querySelector<HTMLElement>("#sample")!;
        let reads = 0;
        const outsideNativeError = () => !(window.event instanceof ErrorEvent && window.event.message.startsWith("ResizeObserver loop"));
        const rect = Element.prototype.getBoundingClientRect;
        const rects = Element.prototype.getClientRects;
        const styles = window.getComputedStyle;
        Element.prototype.getBoundingClientRect = function (this: Element) {
          if (outsideNativeError()) reads += 1;
          return rect.call(this);
        };
        Element.prototype.getClientRects = function (this: Element) {
          if (outsideNativeError()) reads += 1;
          return rects.call(this);
        };
        window.getComputedStyle = (element, pseudo) => {
          if (outsideNativeError()) reads += 1;
          return styles.call(window, element, pseudo);
        };
        let changed = false;
        const observer = new ResizeObserver(() => {
          if (changed) return;
          changed = true;
          // A real, bounded feedback loop: resize the delivered target once in its callback.
          sample.style.width = "120px";
          if (disconnect) observer.disconnect();
        });
        observer.observe(sample);
        // Keep the changed box observed even when its writer disconnects in delivery.
        new ResizeObserver(() => {}).observe(sample);
        // Like repeated settled() calls: idle one-shot observers must not evict live provenance.
        for (let index = 0; index < 40; index++) new ResizeObserver(() => {}).disconnect();
        return new Promise<number>((resolve) => window.addEventListener("error", () => resolve(reads), { once: true }));
      }, path === "second");
      const [report, error, header] = await Promise.all([evidence, failure, summary]);
      expect(earlyReads).toBe(0);
      if (browserName === "webkit") {
        expect(error?.message).toContain("ResizeObserver loop");
        expect(errors.at(-1)).toContain("ResizeObserver loop");
      }
      const parsed: unknown = JSON.parse(report.text().slice("[resize-observer-evidence] ".length));
      const counts: unknown = JSON.parse(header.text().slice("[resize-observer-evidence] ".length));
      expect(counts).toMatchObject({
        kind: "error",
        url: `https://resize.example.test/${path}`,
        droppedEvents: expect.any(Number),
        droppedObservers: 26,
      });
      expect(parsed).toMatchObject({
        kind: "observer",
        stack: expect.stringMatching(/\S/),
        callback: expect.stringContaining("120px"),
        activeTargets: path === "second" ? 0 : 1,
        droppedTargets: 0,
        targets: [
          {
            target: "div#sample",
            box: "content-box",
            active: path !== "second",
            registered: { at: expect.any(Number), stack: expect.stringMatching(/\S/) },
            last: {
              at: expect.any(Number),
              contentRect: { width: 100, height: 20 },
              contentBox: [{ inlineSize: 100, blockSize: 20 }],
              borderBox: [{ inlineSize: 112, blockSize: 32 }],
            },
            atError: {
              contentBox: { inlineSize: 120, blockSize: 20 },
              borderBox: { inlineSize: 132, blockSize: 32 },
              transform: "matrix(1.5, 0, 0, 1.5, 0, 0)",
            },
          },
        ],
      });
    }
    expect(errors).toHaveLength(browserName === "webkit" ? 2 : 0);
  } finally {
    await context.close();
  }
});
