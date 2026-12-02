import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { serverMarkup } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
let markup: string;
beforeAll(async () => {
  [browser, markup] = await Promise.all([launchBrowser(), serverMarkup("../v2-notice-alignment")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const kind of ["untitled", "titled"] as const)
  for (const width of [1440, 390])
    test(`${kind} Notice aligns its sign and adjacent deeds at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.route("http://notice-alignment.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          return path === "/"
            ? route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html><head><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body{margin:0}</style></head><body class="k2-ui">${markup}</body></html>`,
              })
            : route.fulfill({ path: resolve(dist, `.${path}`) });
        });
        await page.goto("http://notice-alignment.test/");
        await page.evaluate(() => document.fonts.ready);
        await settled(page);
        const metrics = await page.locator("[data-case]").evaluateAll((cases) =>
          cases.map((item) => {
            const notice = item.querySelector(".k2-notice")!;
            const text = notice.querySelector(".k2-notice-text")!;
            const icon = notice.querySelector(".k2-icon");
            const box = (element: Element | null) => {
              if (!element) return null;
              const rect = element.getBoundingClientRect();
              const parent = notice.getBoundingClientRect();
              return { x: rect.x - parent.x, y: rect.y - parent.y, width: rect.width, height: rect.height };
            };
            const words = box(text)!;
            const sign = notice.hasAttribute("data-bare") ? null : box(icon);
            const line = Number.parseFloat(getComputedStyle(text).lineHeight);
            return {
              id: item.getAttribute("data-case"),
              titled: notice.hasAttribute("data-title"),
              bare: notice.hasAttribute("data-bare"),
              inset: notice.hasAttribute("data-inset"),
              height: notice.getBoundingClientRect().height,
              text: words,
              line,
              icon: sign,
              end: box(notice.querySelector(".k2-notice-end")),
              deeds: [...notice.querySelectorAll(".k2-notice-end > .k2-btn")].map((element) => box(element)!),
              title: box(notice.querySelector(".k2-notice-title")),
              titleLine: notice.hasAttribute("data-title")
                ? Number.parseFloat(getComputedStyle(notice.querySelector(".k2-notice-title")!).lineHeight)
                : null,
              delta: sign ? sign.y + sign.height / 2 - (words.y + line / 2) : null,
            };
          }),
        );
        expect(metrics).toHaveLength(192);
        for (const found of metrics) {
          if (found.titled !== (kind === "titled")) continue;
          if (found.titled) {
            // the sign stands on the title's first line, also when the title wraps (#5238)
            if (found.icon)
              expect(Math.abs(found.icon.y + found.icon.height / 2 - (found.title!.y + found.titleLine! / 2))).toBeLessThanOrEqual(0.5);
            if (found.end) {
              if (width >= 768) {
                for (const deed of found.deeds)
                  expect(Math.abs(deed.y + deed.height / 2 - (found.title!.y + found.titleLine! / 2))).toBeLessThanOrEqual(0.5);
              } else expect(found.end.y).toBeGreaterThanOrEqual(found.text.y + found.text.height);
            }
            continue;
          }
          if (found.delta !== null) expect(Math.abs(found.delta)).toBeLessThanOrEqual(0.5);
          if (found.end) {
            if (width >= 768 || found.bare) {
              for (const deed of found.deeds)
                expect(Math.abs(deed.y + deed.height / 2 - (found.text.y + found.line / 2))).toBeLessThanOrEqual(0.5);
            } else expect(found.end.y).toBeGreaterThanOrEqual(found.text.y + found.text.height);
          }
          if (!found.inset && (!found.end || width >= 768 || found.bare) && found.text.height <= found.line + 0.5) {
            expect(found.height).toBe(Math.max(52, (found.end?.height ?? 0) + 17));
            expect(Math.abs(found.text.y + found.line / 2 - found.height / 2)).toBeLessThanOrEqual(0.5);
          }
        }
      } finally {
        await page.close();
      }
    });
