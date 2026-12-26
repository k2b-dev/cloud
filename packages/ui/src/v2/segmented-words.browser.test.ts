import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-segmented-words.client";

// A phone shows no tooltip, so nobody can read the rest of a value that is cut there. The widest choices of the applications
// (test/v2-segmented-words.client.tsx) stand here in the room they have at 390 px, in the font of the applications. A choice
// that fails here needs shorter words or a Select.

const ui = resolve(import.meta.dir, "../..");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-segmented-words.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const sheets = ["tabler.css", "onest.css", "styles.css"];
const page = (lang: string) =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">${sheets.map((name) => `<link rel="stylesheet" href="/${name}">`).join("")}` +
  `<link rel="stylesheet" href="/v2.css"><style>body{margin:0;padding:16px}</style></head><body><div id="root"></div></body></html>`;

for (const lang of ["en", "de"])
  test(`${lang}: at 390 px no choice of the applications cuts its own words`, async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
    const tab = await context.newPage();
    const errors = pageErrors(tab);
    try {
      await tab.route("http://k2-words.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/") return route.fulfill({ contentType: "text/html", body: page(lang) });
        if (path === "/v2.css") return route.fulfill({ contentType: "text/css", body: shippedV2Sheet(ui) });
        const type = path.endsWith(".css") ? "text/css" : "font/woff2";
        return route.fulfill({ contentType: type, body: readFileSync(`${ui}/dist${path}`) });
      });
      await tab.goto("http://k2-words.test/");
      await tab.addScriptTag({ content: client });
      await tab.waitForFunction(() => window.__k2Mounted === true);
      await settled(tab);
      await tab.evaluate(() => document.fonts.ready);
      expect(await tab.evaluate(() => [...document.fonts].some((face) => face.family.includes("Onest") && face.status === "loaded"))).toBe(
        true,
      );
      const cut = await tab.locator("[data-place]").evaluateAll((places) =>
        places.map((place) => ({
          place: place.getAttribute("data-place"),
          cut: [...place.querySelectorAll<HTMLElement>(".k2b-segmented-control__option > span, .k2-seg-label")]
            .filter((label) => label.scrollWidth > label.clientWidth)
            .map((label) => label.textContent),
        })),
      );
      expect(cut.length).toBe(7);
      for (const { place, cut: words } of cut)
        if (place === "share") expect(words.length, "the control has to notice words that are cut").toBeGreaterThan(0);
        else expect({ place, words }).toEqual({ place, words: [] });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
