import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
let client: string;
let markup: string;
beforeAll(async () => {
  [browser, client, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-record-wrap"), serverMarkup("../v2-record-wrap")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 1024, 390])
  test(`RecordHead wrap takes two lines in the head's height and keeps all words in its tooltip before and after mounting at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = pageErrors(page);
    try {
      await page.route("http://record-wrap.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path === "/"
          ? route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body{margin:0}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
            })
          : route.fulfill({ path: resolve(dist, `.${path}`) });
      });
      await page.goto("http://record-wrap.test/");
      await page.evaluate(() => document.fonts.ready);
      await settled(page);
      const shape = () =>
        page.evaluate(() => {
          const name = document.querySelector<HTMLElement>("h1.k2-record-name")!;
          const head = name.closest(".k2-bar")!.getBoundingClientRect();
          const box = name.getBoundingClientRect();
          const button = document.querySelector(".k2-bar-end .k2-btn")!.getBoundingClientRect();
          return {
            text: name.textContent,
            cut: name.scrollHeight > name.clientHeight + 1,
            wordElided: name.scrollWidth > name.clientWidth + 1,
            full: name.title,
            height: head.height,
            lines: box.height / Number.parseFloat(getComputedStyle(name).lineHeight),
            inside: box.top >= head.top && box.bottom <= head.bottom && box.right <= button.left,
            body: document.querySelector(".k2-pane")!.getBoundingClientRect().top,
          };
        });
      const sent = await shape();
      // two lines at most stand in the head's 56 px; the whole name is its tooltip
      expect(sent.cut).toBe(width !== 1440);
      expect(sent.wordElided).toBe(width === 390);
      expect(sent.full).toBe(sent.text);
      expect(sent.inside).toBe(true);
      expect(sent.lines).toBeGreaterThan(1);
      expect(sent.lines).toBeLessThanOrEqual(2);
      expect(sent.height).toBe(56);
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      expect(await shape()).toEqual(sent);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
