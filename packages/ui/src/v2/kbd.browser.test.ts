import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { keyboardPlatformScript } from "../intl/shortcut";
import { measureV2Layout } from "./testing";

// Shortcuts as keycaps (test/v2-kbd.demo.tsx) in a real engine with v2.css: one round cap per key, the keys heard by
// name, a menu entry's `keys`, and the keyboard the page names. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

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

const pageHtml = (head = "") =>
  `<!doctype html><html lang="de"><head><meta charset="utf-8">${head}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`;

const withPage = async (run: (page: Page) => Promise<void>, width = 1440) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(pageHtml());
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
/** The caps a person sees in a row: the keyboard that does not show is not rendered. */
const caps = (page: Page, title: string) => page.locator(".k2-row", { hasText: title }).locator(".k2-kbd-key:visible").allTextContents();

test("server markup: one keyboard where one is given or the caps do not differ, both where they do", () => {
  expect(markup).toContain("Befehlstaste K");
  expect(markup).toContain(">⌘<");
  expect(markup).toContain(">Strg<");
  // "Befehle" (mod+shift+p) holds both keyboards; "Suchen", "Senden" and "Abbrechen" (escape) hold one
  expect(markup.match(/data-k2-kbd-other/g)).toHaveLength(1);
  expect(markup.match(/data-k2-kbd-apple/g)).toHaveLength(1);
  expect(markup).toContain("Steuerung Umschalttaste P");
  expect(markup).toContain("Umschalttaste Befehlstaste P");
});

test("keycaps: one round cap per key in the meta type; the keys are heard by name, the caps are not", async () => {
  await withPage(async (page) => {
    expect(await caps(page, "Suchen")).toEqual(["⌘", "K"]);
    expect(await caps(page, "Senden")).toEqual(["Strg", "↵"]);
    expect(await caps(page, "Abbrechen")).toEqual(["Esc"]);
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
    // the page names no keyboard: the other keyboards' caps, whatever the browser runs on
    expect(await entry.locator(".k2-kbd-key:visible").allTextContents()).toEqual(["Strg", "D"]);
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

// The markup is the same on every device; `keyboardPlatformScript` in the head names an Apple device on <html> before the
// first paint, and CSS shows that keyboard's caps. An island renders again over the server's markup (it does not
// hydrate): its first render shows what the server sent, in a Mac browser too, and the keys are heard once.
const everyCap = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-row")].map((row) => ({
      row: row.querySelector(".k2-row-title")?.textContent,
      caps: [...row.querySelectorAll(".k2-kbd-key")]
        .filter((cap) => cap.getClientRects().length > 0)
        .map((cap) => {
          const box = cap.getBoundingClientRect();
          return { text: cap.textContent, left: box.left, top: box.top, width: box.width, height: box.height };
        }),
      // what assistive technology hears: only names that are rendered
      heard: [...row.querySelectorAll(".k2-kbd-name")].filter((name) => name.getClientRects().length > 0).map((name) => name.textContent),
    })),
  );
for (const scene of [
  {
    name: "a Mac with the keyboard script",
    head: `<script>${keyboardPlatformScript}</script>`,
    caps: ["⇧", "⌘", "P"],
    heard: "Umschalttaste Befehlstaste P",
  },
  { name: "a Mac on a page without the script", head: "", caps: ["Strg", "Umschalt", "P"], heard: "Steuerung Umschalttaste P" },
])
  test(`${scene.name}: the island's first render shows the server's caps, heard once`, async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      // a Mac before any script of the page runs: what the keyboard script, and any detection in the browser, reads
      await page.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel", configurable: true });
        if ("userAgentData" in Navigator.prototype)
          Object.defineProperty(Navigator.prototype, "userAgentData", { get: () => ({ platform: "macOS" }), configurable: true });
      });
      await page.route("https://kbd.test/", (route) => route.fulfill({ contentType: "text/html", body: pageHtml(scene.head) }));
      await page.goto("https://kbd.test/");
      expect(await page.evaluate(() => navigator.platform)).toBe("MacIntel");
      await settled(page);
      const server = await everyCap(page);
      await page.addScriptTag({ content: bundle });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      const island = await everyCap(page);
      const commands = server.find((row) => row.row === "Befehle");
      expect(commands?.caps.map((cap) => cap.text)).toEqual(scene.caps);
      expect(commands?.heard).toEqual([scene.heard]);
      expect(island).toEqual(server);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
