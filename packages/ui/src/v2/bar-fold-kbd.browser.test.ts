import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-bar-fold-kbd.client";
import { bundleV2Entry } from "../../test/v2-bundle";
import { describeV2Page } from "./testing";

// A button with keycaps (`Kbd`) in a head, wide and then folded into its "…": the entry is named by the button's words alone, and its
// shortcut stands at its end as the keycaps of the page's keyboard, heard once. The keycaps hold both keyboards, so
// words taken from all of the button's text would carry both keyboards' names and caps into the menu.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 auto 0 0; width: 1000px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-bar-fold-kbd.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const scene of [
  { keyboard: "other", html: "", caps: ["Strg", "K"], heard: "Steuerung K" },
  { keyboard: "apple", html: ' data-k2-keyboard="apple"', caps: ["⌘", "K"], heard: "Befehlstaste K" },
])
  test(`a folded button with keycaps, ${scene.keyboard} keyboard: the entry says "Suchen" and shows one shortcut`, async () => {
    const page = await browser.newPage({ viewport: { width: 1024, height: 700 } });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      await page.setContent(
        `<!doctype html><html lang="de"${scene.html}><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
      );
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Mounted === true);
      await settled(page);
      // wide, nothing folds: the outline names the button by its words and the keycaps by the page's keyboard, once
      const outline = await describeV2Page(page, "#root");
      expect(outline).toContain("[Suchen]");
      expect(outline).toContain(`[${scene.heard}]`);
      expect(outline).not.toContain(scene.keyboard === "apple" ? "Steuerung K" : "Befehlstaste K");
      expect(await page.getByRole("button", { name: "Weitere Aktionen" }).count()).toBe(0);
      // narrow: the actions fold into "…"
      await page.evaluate(() => document.getElementById("root")?.style.setProperty("width", "360px"));
      await settled(page);
      await page.getByRole("button", { name: "Weitere Aktionen" }).click();
      const entry = page.getByRole("menuitem", { name: /^Suchen/ });
      await entry.waitFor({ state: "visible" });
      expect(await entry.locator(".k2-mi-label").textContent()).toBe("Suchen");
      expect(await entry.locator(".k2-kbd-key:visible").allTextContents()).toEqual(scene.caps);
      // what assistive technology hears: the words and one keyboard's names
      const heard = await entry.evaluate((item) =>
        [...item.querySelectorAll(".k2-kbd-name")].filter((name) => name.getClientRects().length > 0).map((name) => name.textContent),
      );
      expect(heard).toEqual([scene.heard]);
      await entry.click();
      expect(await page.evaluate(() => window.__deeds)).toEqual(["Suchen"]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
