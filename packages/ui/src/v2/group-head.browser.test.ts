import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { GroupHeadFixture } = await import("../../test/v2-group-head.fixture");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const heads = ["Plain", "Plain with meta", "Plain folded", "Signed", "Signed with meta", "Signed folded"] as const;

for (const width of [1440, 390])
  test(`${width}: a group head keeps the sign's column only with a sign and a second line only with meta`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 1200 } });
    try {
      const markup = renderToString(() => createComponent(GroupHeadFixture, {}));
      await page.route("http://k2-group-head.test/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}.frame{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div class="frame">${markup}</div></body></html>`,
        });
      });
      await page.goto("http://k2-group-head.test/");
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      await settled(page);
      const measured = await page.evaluate((titles) => {
        const centre = (box: DOMRect) => box.top + box.height / 2;
        return titles.map((name) => {
          const group = document.querySelector(`section.k2-group[aria-label="${name}"]`);
          const head = group?.querySelector(":scope > .k2-gh");
          const title = head?.querySelector(":scope > .k2-gh-title");
          const end = head?.querySelector(":scope > .k2-gh-end");
          if (!(head instanceof HTMLElement) || !title || !end) throw new Error(`Expected the head of ${name}`);
          const sign = head.querySelector(":scope > .k2-icon, :scope > .k2-stile")?.getBoundingClientRect();
          const meta = head.querySelector(":scope > .k2-gh-meta")?.getBoundingClientRect();
          const box = head.getBoundingClientRect();
          const style = getComputedStyle(head);
          const text = title.getBoundingClientRect();
          const tail = end.getBoundingClientRect();
          return {
            name,
            // the title's start measured from the head's inner (text) edge
            inset: text.left - box.left - Number.parseFloat(style.paddingLeft),
            signRight: sign ? sign.right - box.left - Number.parseFloat(style.paddingLeft) : undefined,
            signCentre: sign ? centre(sign) : undefined,
            titleCentre: centre(text),
            titleBottom: text.bottom,
            metaLeft: meta?.left,
            metaTop: meta?.top,
            metaBottom: meta?.bottom,
            metaCentre: meta ? centre(meta) : undefined,
            titleLeft: text.left,
            endLeft: tail.left,
            endTop: tail.top,
            endCentre: centre(tail),
            innerCentre:
              box.top +
              Number.parseFloat(style.paddingTop) +
              (box.height - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom)) / 2,
          };
        });
      }, heads);
      for (const head of measured) {
        const signed = head.name.startsWith("Signed");
        const withMeta = head.name.endsWith("with meta");
        // the sign's column and its 8 px gap stand only with a sign
        if (signed) {
          expect(head.signRight).toBeCloseTo(16, 0);
          expect(head.inset).toBeCloseTo(24, 0);
        } else {
          expect(head.signRight).toBeUndefined();
          expect(head.inset).toBeCloseTo(0, 0);
        }
        // meta stands under the title, on its edge
        if (withMeta) {
          expect(head.metaLeft).toBeCloseTo(head.titleLeft, 0);
          expect(head.metaTop!).toBeGreaterThanOrEqual(head.titleBottom - 0.5);
        }
        // a sign stands beside the title without meta and beside both lines with it
        if (signed && !withMeta) expect(Math.abs(head.signCentre! - head.titleCentre)).toBeLessThanOrEqual(1);
        if (signed && withMeta) {
          expect(head.signCentre!).toBeGreaterThan(head.titleCentre);
          expect(head.signCentre!).toBeLessThan(head.metaCentre!);
        }
        if (width === 1440) {
          if (signed && withMeta) expect(Math.abs(head.signCentre! - head.innerCentre)).toBeLessThanOrEqual(1);
          // wide: the end stands on the title's line without meta, centred over both lines with it
          if (withMeta) expect(Math.abs(head.endCentre - head.innerCentre)).toBeLessThanOrEqual(1);
          else expect(Math.abs(head.endCentre - head.titleCentre)).toBeLessThanOrEqual(1);
        } else {
          // phone: the end takes a line of its own under the title (and meta), on the title's edge
          expect(head.endLeft).toBeCloseTo(head.titleLeft, 0);
          expect(head.endTop).toBeGreaterThanOrEqual((withMeta ? head.metaBottom! : head.titleBottom) - 0.5);
        }
      }
    } finally {
      await page.close();
    }
  });
