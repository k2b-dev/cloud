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
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-kbd"), serverMarkup("../v2-kbd"), launchBrowser()]);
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
    // the browser's own keyboard: ⌘ on an Apple keyboard, Strg elsewhere
    expect(keys.length).toBe(2);
    expect(["⌘", "Strg"]).toContain(keys[0]!);
    expect(keys[1]).toBe("D");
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
