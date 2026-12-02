import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-row-title.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 1024, 390])
  test(`Row titles keep words and at most two lines at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    try {
      await page.route("http://row-title.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path === "/"
          ? route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html><head><link rel="stylesheet" href="/plex.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body{margin:0}.k2-list{width:300px;max-width:100%}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
            })
          : route.fulfill({ path: resolve(dist, `.${path}`) });
      });
      await page.goto("http://row-title.test/");
      await page.addScriptTag({ content: client });
      await page.locator(".k2-row-title").last().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await settled(page);
      const titles = await page.locator(".k2-row-title").evaluateAll((elements) =>
        elements.map((element) => {
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let broken = false;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const words = node.textContent?.matchAll(/\S+/g) ?? [];
            for (const word of words) {
              if (word[0].length > 20) continue;
              const range = document.createRange();
              range.setStart(node, word.index);
              range.setEnd(node, word.index + word[0].length);
              if (new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size > 1) broken = true;
            }
          }
          return {
            lines: box.height / Number.parseFloat(style.lineHeight),
            broken,
            hint: element.getAttribute("title"),
            text: element.textContent,
            overflow: style.overflowWrap,
            clamp: style.webkitLineClamp,
          };
        }),
      );
      expect(titles).toHaveLength(5);
      expect(titles[0]?.lines).toBe(1);
      expect(titles[3]?.lines).toBe(1);
      for (const title of titles) expect(title.lines).toBeLessThanOrEqual(2.01);
      for (const title of titles) {
        expect(title.broken).toBe(false);
        expect(title.hint).toBe(title.text);
        expect(title.overflow).toBe("break-word");
        expect(title.clamp).toBe("2");
      }
      for (const index of [1, 2, 4]) expect(titles[index]?.lines).toBe(2);
      expect(
        await page.locator(".k2-row > .k2-row-open").evaluateAll((elements) => elements.map((element) => element.getAttribute("title"))),
      ).toEqual(titles.map((title) => title.text));
      await page
        .getByRole("link", { name: titles[1]?.text ?? "", exact: true })
        .first()
        .waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    } finally {
      await page.close();
    }
  });
