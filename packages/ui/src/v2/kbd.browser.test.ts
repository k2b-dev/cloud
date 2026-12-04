import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { measureV2Layout } from "./testing";

// Shortcuts as keycaps (test/v2-kbd.demo.tsx) in a real engine with v2.css: the server's caps, one round cap per key,
// the keys heard by name, and a menu entry's `keys`. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
let markup: string;
let appleMarkup: string;
beforeAll(async () => {
  [bundle, markup, appleMarkup, browser] = await Promise.all([
    demoBundle("../v2-kbd"),
    serverMarkup("../v2-kbd"),
    serverMarkup("../v2-kbd-apple"),
    launchBrowser(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (run: (page: Page) => Promise<void>, width = 1440) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const caps = (page: Page, title: string) => page.locator(".k2-row", { hasText: title }).locator(".k2-kbd-key").allTextContents();

test("server markup: the caps of the given keyboard, the other keyboards' caps without one, the keys' names", () => {
  expect(markup).toContain("Befehlstaste K");
  expect(markup).toContain(">⌘<");
  expect(markup).toContain(">Strg<");
  // without a platform the server cannot know the keyboard: it sends the other keyboards' caps
  expect(markup).toContain("Steuerung Umschalttaste P");
});

test("keycaps: one round cap per key in the meta type; the keys are heard by name, the caps are not", async () => {
  await withPage(async (page) => {
    expect(await caps(page, "Suchen")).toEqual(["⌘", "K"]);
    expect(await caps(page, "Senden")).toEqual(["Strg", "↵"]);
    const shape = await page.locator(".k2-row", { hasText: "Suchen" }).evaluate((row) => {
      const kbd = row.querySelector(".k2-kbd");
      const cap = row.querySelector(".k2-kbd-key");
      const name = row.querySelector(".k2-kbd-name");
      if (!kbd || !(cap instanceof HTMLElement) || !(name instanceof HTMLElement)) throw new Error("Expected keycaps");
      const box = cap.getBoundingClientRect();
      return {
        height: box.height,
        width: box.width,
        radius: getComputedStyle(cap).borderTopLeftRadius,
        hidden: cap.getAttribute("aria-hidden"),
        name: name.textContent,
        nameWidth: name.getBoundingClientRect().width,
        part: kbd.getAttribute("data-k2-part"),
      };
    });
    expect(shape.height).toBe(18);
    expect(shape.width).toBeGreaterThanOrEqual(18);
    expect(shape.radius).not.toBe("0px");
    expect(shape.hidden).toBe("true");
    expect(shape.name).toBe("Befehlstaste K");
    expect(shape.nameWidth).toBeLessThanOrEqual(1);
    expect(shape.part).toBe("Kbd");
  });
});

test("a menu entry with keys shows its shortcut as keycaps after its words", async () => {
  await withPage(async (page) => {
    await page.getByRole("button", { name: "Aktionen" }).click();
    const entry = page.getByRole("menuitem", { name: /Duplizieren/ });
    await entry.waitFor({ state: "visible" });
    const keys = await entry.locator(".k2-kbd-key").allTextContents();
    // the page names no keyboard: the other keyboards' caps, whatever the browser runs on
    expect(keys).toEqual(["Strg", "D"]);
    const order = await entry.evaluate((item) => {
      const label = item.querySelector(".k2-mi-label")?.getBoundingClientRect();
      const kbd = item.querySelector(".k2-kbd")?.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      if (!label || !kbd) throw new Error("Expected the entry's words and keycaps");
      return {
        after: kbd.left - label.right,
        inside: kbd.right <= box.right + 0.5,
        centre: Math.abs(kbd.top + kbd.height / 2 - (box.top + box.height / 2)),
      };
    });
    expect(order.after).toBeGreaterThan(0);
    expect(order.inside).toBe(true);
    expect(order.centre).toBeLessThanOrEqual(1);
  });
});

for (const width of [1440, 390])
  test(`layout at ${width} px: edges, lines, type roles and grips hold with keycaps`, async () => {
    await withPage(async (page) => {
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    }, width);
  });

// An island renders again over the server's markup (it does not hydrate): its first render must show the caps the server
// sent. The keyboard comes from the request (a provider on the server, <html data-k2-keyboard> in the island), never
// from the browser, so a Mac browser on a page that names no keyboard shows the same caps on both passes too.
const everyCap = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-row")].map((row) => ({
      row: row.querySelector(".k2-row-title")?.textContent,
      caps: [...row.querySelectorAll(".k2-kbd-key")].map((cap) => {
        const box = cap.getBoundingClientRect();
        return { text: cap.textContent, left: box.left, top: box.top, width: box.width, height: box.height };
      }),
      name: row.querySelector(".k2-kbd-name")?.textContent,
    })),
  );
for (const scene of [
  { name: "a request from an Apple keyboard", server: () => appleMarkup, html: ' data-k2-keyboard="apple"', command: ["⇧", "⌘", "P"] },
  { name: "a page that names no keyboard", server: () => markup, html: "", command: ["Strg", "Umschalt", "P"] },
])
  test(`${scene.name}: the island's first render shows the server's caps, in a Mac browser too`, async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"${scene.html}><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${scene.server()}</div></body></html>`,
      );
      await settled(page);
      // a Mac browser, before the island's code runs: what a detection in the browser would read
      // (an init script does not reach a document written with setContent)
      await page.evaluate(() => Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel", configurable: true }));
      expect(await page.evaluate(() => navigator.platform)).toBe("MacIntel");
      const server = await everyCap(page);
      await page.addScriptTag({ content: bundle });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      const island = await everyCap(page);
      expect(server.find((row) => row.row === "Befehle")?.caps.map((cap) => cap.text)).toEqual(scene.command);
      expect(island).toEqual(server);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
