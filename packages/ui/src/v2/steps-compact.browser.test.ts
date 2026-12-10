import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-steps-compact.client";
import { foldScript } from "./fold-prepaint";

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
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "steps-compact-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-steps-compact.server.tsx", "ssr"));
  ({ render: server } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-steps-compact.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} ${dark ? "dark" : "light"}: compact steps hydrate without movement and keep states, links and folding`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: dark ? "dark" : "light" });
      const errors = pageErrors(page);
      try {
        const { html, script } = server();
        await page.setContent(
          `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8">${script}<script>${foldScript}</script><style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
        );
        await page.evaluate(() => document.fonts.ready);
        await settled(page);
        const compact = page.getByRole("list", { name: "Compact delivery", exact: true });
        const run = page.getByRole("list", { name: "Compact run", exact: true });
        const standard = page.getByRole("list", { name: "Standard delivery", exact: true });
        const boxes = () =>
          page.locator(".k2-step").evaluateAll((els) =>
            els.map((el) => {
              const box = el.getBoundingClientRect();
              return [box.x, box.y, box.width, box.height];
            }),
          );
        const before = await boxes();
        await page.addScriptTag({ content: bundle });
        await settled(page);
        expect(await boxes()).toEqual(before);
        expect(await compact.locator("[aria-current=step] .k2-step-label").innerText()).toBe("Prepared");
        expect(await run.getByRole("img").count()).toBe(5);
        expect(await run.innerText()).toContain("Waiting for approval");
        expect(await run.innerText()).toContain("Cancelled by the organiser");
        const mark = compact.locator(".k2-step-mark").first();
        expect((await mark.boundingBox())!.width).toBe(16);
        expect((await standard.locator(".k2-step-mark").first().boundingBox())!.width).toBe(20);
        expect(
          await compact
            .locator(".k2-step-label")
            .first()
            .evaluate((el) => getComputedStyle(el).fontSize),
        ).toBe(
          await standard
            .locator(".k2-step-label")
            .first()
            .evaluate((el) => getComputedStyle(el).fontSize),
        );
        expect((await compact.boundingBox())!.height).toBeLessThan((await standard.boundingBox())!.height);
        const part = compact.locator("[data-state=partial]").first();
        expect(await part.locator(".k2-step-mark").evaluate((el) => getComputedStyle(el, "::after").backgroundImage)).toContain(
          "conic-gradient",
        );
        expect(await part.evaluate((el) => getComputedStyle(el, "::before").backgroundImage)).toContain("repeating-linear-gradient");
        const link = compact.getByRole("link", { name: "6 of 10 copies", exact: true });
        await link.focus();
        expect(await link.evaluate((el) => el === document.activeElement)).toBe(true);
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `steps-compact-demo-light-${width}.png`) });
        }
        await page.evaluate(() => window.__stepsCompact?.(false));
        await settled(page);
        expect((await mark.boundingBox())!.width).toBe(20);
        expect(await link.evaluate((el) => el === document.activeElement)).toBe(true);
        await page.evaluate(() => window.__stepsCompact?.(true));
        if (width === 1440) {
          await compact.evaluate((el) => el.style.setProperty("width", "220px"));
          await settled(page);
          expect(await compact.getAttribute("data-fold")).toBe("");
          await compact.evaluate((el) => el.style.removeProperty("width"));
          await settled(page);
          expect(await compact.getAttribute("data-fold")).toBeNull();
        }
        expect(await compact.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30000);
