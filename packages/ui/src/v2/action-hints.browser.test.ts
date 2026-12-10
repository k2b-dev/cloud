import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-action-hints.client";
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
let server: () => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "ui-hints-hydration-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-action-hints.server.tsx", "ssr"));
  ({ render: server } = await import(serverFile));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-action-hints.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const dark of [false, true])
    for (const keyboard of ["other", "apple"])
      test(`${keyboard} ${width} ${dark ? "dark" : "light"}: chip titles and key hints use existing names, locale and phone rules`, async () => {
        const phone = width === 390;
        const page = await browser.newPage({
          viewport: { width, height: 800 },
          colorScheme: dark ? "dark" : "light",
          isMobile: phone,
          hasTouch: phone,
        });
        const errors = pageErrors(page);
        try {
          const { html, script } = server();
          await page.setContent(
            `<!doctype html><html lang="de" data-k2-keyboard="${keyboard}"${dark ? ' class="dark"' : ""}><head><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
          );
          await settled(page);
          const save = page.getByRole("button", { name: "Projekt speichern", exact: true });
          const before = await save.boundingBox();
          await page.addScriptTag({ content: bundle });
          await settled(page);
          expect(await save.boundingBox()).toEqual(before);
          const chip = page.locator("[data-k2-part=Chip]").filter({ hasText: "Bereit" });
          expect(await chip.getAttribute("title")).toBe("Bereit");
          expect(await page.getByRole("link", { name: "Projekt", exact: true }).getAttribute("title")).toBe("Projekt");
          expect(await page.getByRole("button", { name: "Offen", exact: true }).getAttribute("title")).toBe("Offen");
          const search = page.getByRole("button", { name: "Suchen", exact: true });
          const caps = search.locator(".k2-btn-label .k2-kbd");
          expect(await caps.isVisible()).toBe(!phone);
          expect(await page.getByRole("button", { name: "Kopieren", exact: true }).locator(".k2-kbd").count()).toBe(0);
          expect(await page.getByRole("button", { name: /^Exportieren/ }).isDisabled()).toBe(true);
          for (const platform of ["other", "apple"]) {
            await page.locator("html").evaluate((el, value) => el.setAttribute("data-k2-keyboard", value), platform);
            for (const button of [search, save]) {
              const desc = await button.getAttribute("aria-describedby");
              expect(desc).not.toBeNull();
              const hint = page.locator(`[id="${desc}"]`);
              const spoken = await hint.ariaSnapshot();
              expect(spoken).toContain(platform === "apple" ? "Befehlstaste" : "Steuerung");
              expect(spoken).not.toContain(platform === "apple" ? "Steuerung" : "Befehlstaste");
            }
            const box = await save.boundingBox();
            const next = await page.getByRole("heading", { name: "Projektstatus" }).boundingBox();
            await page.evaluate(() => window.__setHintsBusy?.(true));
            expect(await save.boundingBox()).toEqual(box);
            expect(await page.getByRole("heading", { name: "Projektstatus" }).boundingBox()).toEqual(next);
            await page.evaluate(() => window.__setHintsBusy?.(false));
            expect(await save.boundingBox()).toEqual(box);
          }
          if (!phone) {
            await page.locator("html").evaluate((el) => el.setAttribute("data-k2-keyboard", "other"));
            expect(await search.getAttribute("aria-label")).toBeNull();
            expect(await search.getAttribute("aria-labelledby")).not.toBeNull();
            expect(await search.innerText()).toContain("Strg");
            await page.locator("html").evaluate((el) => el.setAttribute("data-k2-keyboard", "apple"));
            expect(await search.innerText()).toContain("⌘");
          }
          if (!dark && process.env.UI_FEATURE_SHOTS) {
            mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
            await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `action-hints-light-${width}.png`) });
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
          const dynamic = [
            page.getByRole("button", { name: "Apply", exact: true }),
            page.getByRole("button", { name: "Apply changes", exact: true }),
          ];
          for (const enabled of [false, true, false]) {
            await page.evaluate((enabled) => window.__setHintsKeys?.(enabled), enabled);
            await settled(page);
            for (const [index, button] of dynamic.entries()) {
              expect(await button.count()).toBe(1);
              expect((await button.getAttribute("aria-describedby")) !== null).toBe(enabled);
              expect((await button.getAttribute("aria-labelledby")) !== null).toBe(enabled && index === 0);
              const snapshot = await button.ariaSnapshot();
              expect(snapshot).toContain(index === 0 ? "Apply" : "Apply changes");
              if (enabled) {
                const id = await button.getAttribute("aria-describedby");
                expect(await page.locator(`[id="${id}"]`).ariaSnapshot()).toContain("Befehlstaste");
              }
            }
          }
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 30_000);
