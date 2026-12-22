import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
let client: string;
let markup: string;
beforeAll(async () => {
  [browser, client, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-row-marks"), serverMarkup("../v2-row-marks")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const marks = (page: Page) =>
  page.locator(".k2-virtual-item > .k2-row").evaluateAll((rows) =>
    rows.slice(0, 4).map((row) => {
      const area = row.getBoundingClientRect();
      const bounds = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
      const word = row.querySelector(".k2-chip-text, .k2-row-marks .k2-text")!;
      const slot = bounds(".k2-row-marks");
      const content = [...row.querySelectorAll(".k2-row-marks > *")].map((el) => el.getBoundingClientRect());
      const preview = bounds(".k2-row-l3");
      return {
        title: bounds(".k2-row-title").width,
        subject: bounds(".k2-row-l2").width,
        preview: preview.width,
        height: area.height,
        beside: slot.left >= preview.right && slot.right <= area.right,
        inside: content.every(
          (r) => r.left >= slot.left - 0.5 && r.right <= slot.right + 0.5 && r.top >= area.top && r.bottom <= area.bottom,
        ),
        separate: content.every((r, index) => !index || r.left >= content[index - 1]!.right),
        text: word.textContent,
        wordWidth: word.clientWidth,
        wordHeight: word.getBoundingClientRect().height,
        ellipsis: getComputedStyle(word).textOverflow,
        cut: word.scrollWidth > word.clientWidth,
        symbols: content.slice(1).map((r) => Math.round(r.width)),
      };
    }),
  );

for (const width of [320, 390, 768, 1024, 1440])
  test(`virtual row marks at ${width} keep a long tag or text beside the icons, avatar and preview`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.route("https://row-marks.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body{margin:0}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
        });
      });
      await page.goto("https://row-marks.test/");
      await settled(page);
      const sent = await marks(page);
      expect(sent).toHaveLength(4);
      for (const [index, row] of sent.entries()) {
        expect(row.title).toBeGreaterThan(50);
        expect(row.subject).toBeGreaterThan(100);
        expect(row.preview).toBeGreaterThan(70);
        expect(row.height).toBe(width >= 1024 ? 45 : 73);
        expect(row.beside && row.inside && row.separate).toBe(true);
        expect(row.symbols).toEqual(index === 0 ? [] : [14, 14, 20]);
        expect(row.wordWidth).toBeGreaterThan(20);
        expect(row.wordHeight).toBeLessThanOrEqual(20);
        expect(row.ellipsis).toBe("ellipsis");
        expect(row.cut).toBe(index !== 2);
        if (index < 2) expect(row.text).toBe("Jahresabschluss".repeat(12));
      }
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      expect(await marks(page)).toEqual(sent);
      if (width === 1440) {
        await page.addStyleTag({ content: "#root { width: 320px; }" });
        await settled(page);
        const narrow = await marks(page);
        expect(narrow).toHaveLength(4);
        for (const row of narrow) {
          expect(row.height).toBe(73);
          expect(row.title).toBeGreaterThan(50);
          expect(row.preview).toBeGreaterThan(70);
          expect(row.wordHeight).toBeLessThanOrEqual(20);
          expect(row.beside && row.inside && row.separate).toBe(true);
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
