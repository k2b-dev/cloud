import { afterAll, beforeAll, expect } from "bun:test";
import { readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "./browser";
import { bundleV2Entry } from "./v2-bundle";
import type { VirtualScene } from "./v2-virtual.fixture";

const css = readFileSync(resolve(import.meta.dir, "../src/v2/v2.css"), "utf8");
const testCss = "html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let client: string;
export let server: (scene: VirtualScene) => { html: string; script: string };
const serverFile = resolve(tmpdir(), `k2-virtual-server-${process.pid}.mjs`);
beforeAll(async () => {
  const code = await bundleV2Entry("v2-virtual.server.tsx", "ssr");
  await Bun.write(serverFile, code);
  ({ render: server } = await import(serverFile));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-virtual.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  unlinkSync(serverFile);
});

export const withPage = async (scene: VirtualScene, run: (page: Page) => Promise<void>, width = 1440, probe = false, touch = false) => {
  const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: touch });
  page.setDefaultTimeout(5000);
  if (scene.cachedRetry)
    await page.addInitScript(() => {
      let pressed = false;
      new MutationObserver(() => {
        if (pressed || window.__virtual?.calls !== 10) return;
        const retry = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Retry");
        if (retry) {
          pressed = true;
          retry.click();
        }
      }).observe(document, { childList: true, subtree: true });
    });
  const errors = pageErrors(page);
  const warnings: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("computations created outside")) warnings.push(message.text());
  });
  const markup = server(scene);
  try {
    await page.route("https://virtual.test/**", (route) =>
      route.fulfill({
        // UTF-8, so words beyond ASCII (a German scene, `locale: "de"`) read as written
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><html lang="en"><head>${markup.script}<style>${css}${testCss}${scene.layout === "document" ? "#root{position:static;display:block}html,body{height:auto}" : ""}</style></head><body class="k2-ui"><div id="root">${markup.html}</div><script>window.__virtualConfig=${JSON.stringify(scene)};window.__virtualFrame=0;const tick=()=>{window.__virtualFrame++;requestAnimationFrame(tick)};requestAnimationFrame(tick);${probe ? 'window.__virtualSSRFirst=[...document.querySelectorAll("[data-virtual-index]")].find((row)=>row.getClientRects().length>0);const box=window.__virtualSSRFirst.getBoundingClientRect();window.__virtualSSRBox={top:box.top,height:box.height};window.__virtualSSRScroll=document.querySelector(".k2-pane > .k2-scroll")?.scrollHeight;' : ""}</script><script>${client.replaceAll("</script", "<\\/script")}</script></body></html>`,
      }),
    );
    await page.goto("https://virtual.test/list");
    await page.waitForFunction(() => window.__virtualHydrated);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  } finally {
    await page.close();
  }
};
export const scroller = (page: Page, table = false) => page.locator(table ? ".k2-table-scroll" : ".k2-pane > .k2-scroll");
export const scroll = async (page: Page, offset: number, table = false) => {
  await scroller(page, table).evaluate((element, top) => {
    element.scrollTop = top;
  }, offset);
  await settled(page);
};
