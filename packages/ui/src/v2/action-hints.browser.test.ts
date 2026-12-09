import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = ["onest.css", "tabler.css"]
  .map((name) =>
    readFileSync(resolve(import.meta.dir, "../../dist", name), "utf8").replace(
      /url\((["']?)(\.\/[^"')]+)\1\)/g,
      (_, _quote: string, file: string) =>
        `url(data:font/woff2;base64,${readFileSync(resolve(import.meta.dir, "../../dist", file)).toString("base64")})`,
    ),
  )
  .join("\n");
let browser: Browser;
let bundle: string;
beforeAll(async () => {
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-action-hints.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} ${dark ? "dark" : "light"}: chip titles and key hints use existing names, locale and phone rules`, async () => {
      const phone = width === 390;
      const page = await browser.newPage({
        viewport: { width, height: 800 },
        colorScheme: dark ? "dark" : "light",
        isMobile: phone,
        hasTouch: phone,
      });
      const errors = pageErrors(page);
      try {
        await page.setContent(
          `<!doctype html><html lang="de"${dark ? ' class="dark"' : ""}><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
        );
        await page.addScriptTag({ content: bundle });
        await settled(page);
        const chip = page.locator("[data-k2-part=Chip]").filter({ hasText: "Bereit" });
        expect(await chip.getAttribute("title")).toBe("Alle sieben Prüfungen sind erfolgreich abgeschlossen.");
        expect(await page.getByRole("link", { name: "Projekt", exact: true }).getAttribute("title")).toBe("Projektübersicht öffnen");
        expect(await page.getByRole("button", { name: "Offen", exact: true }).getAttribute("title")).toBe("Nach offenen Aufgaben filtern");
        const search = page.getByRole("button", { name: /^Suchen/ });
        const caps = search.locator(".k2-kbd");
        expect(await caps.isVisible()).toBe(!phone);
        expect(await page.getByRole("button", { name: "Kopieren", exact: true }).locator(".k2-kbd").count()).toBe(0);
        expect(await page.getByRole("button", { name: /^Exportieren/ }).isDisabled()).toBe(true);
        if (!phone) {
          expect(await search.getAttribute("aria-label")).toBeNull();
          expect(await search.innerText()).toContain("Strg");
          await page.locator("html").evaluate((el) => el.setAttribute("data-k2-keyboard", "apple"));
          expect(await search.innerText()).toContain("⌘");
        }
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `action-hints-light-${width}.png`) });
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
