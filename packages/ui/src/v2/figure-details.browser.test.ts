import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-figure-details.client";
import type { FigureValue } from "./figures";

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
let server: (locale: string, value?: FigureValue) => { html: string; script: string };
beforeAll(async () => {
  const file = resolve(mkdtempSync(resolve(tmpdir(), "figure-details-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-figure-details.server.tsx", "ssr"));
  ({ render: server } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-figure-details.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("server figures retain native links, exact localized money and direction names", () => {
  const { html } = server("de-DE");
  expect(html).toContain("1.234,56");
  expect(html).toContain("12,345");
  expect(html).toContain("fallend");
  expect(html).toContain("steigend");
  expect(html.match(/href="#open"/g)).toHaveLength(1);
  expect(html).toContain('href="#monthly"');
  expect(server("en-US", { amount: 2500, currency: "JPY" }).html).toContain("2,500");
  expect(server("de-DE", { amount: Number.MAX_SAFE_INTEGER, currency: "EUR" }).html).toContain("90.071.992.547.409,91");
});

for (const locale of ["de-DE", "en-US"])
  for (const width of [1440, 390])
    for (const dark of [false, true])
      test(`figure details ${locale} ${width} ${dark ? "dark" : "light"}: hydration, independent links and refresh geometry`, async () => {
        const page = await browser.newPage({
          viewport: { width, height: 900 },
          colorScheme: dark ? "dark" : "light",
          reducedMotion: "reduce",
          isMobile: width === 390,
          hasTouch: width === 390,
        });
        page.setDefaultTimeout(3000);
        const errors = pageErrors(page);
        try {
          const { html, script } = server(locale);
          await page.route("http://figure-details.test/**", (route) =>
            route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="${locale}"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
            }),
          );
          await page.goto("http://figure-details.test/");
          await settled(page);
          const boxes = () =>
            page.locator(".k2-figures-main,.k2-figure,.k2-figures-meta,.k2-figure-meta").evaluateAll((els) =>
              els.map((el) => {
                const r = el.getBoundingClientRect();
                return { x: r.x, y: r.y, width: r.width, height: r.height };
              }),
            );
          const before = await boxes();
          const amount = locale === "de-DE" ? "1.234,56" : "1,234.56";
          const target = page.getByRole("link", { name: /^Open value:/ });
          expect(await target.getAttribute("href")).toBe("#open");
          expect(await page.locator("a a,a button,a input,span div").count()).toBe(0);
          expect(await page.locator(".k2-figures-meta > div.k2-held,.k2-figure-meta > div.k2-held").count()).toBe(4);
          expect(await page.locator(".k2-figures-value").innerText()).toContain(amount);
          expect(await page.getByRole("img", { name: locale === "de-DE" ? "fallend" : "decreasing", exact: true }).count()).toBe(1);
          await page.addScriptTag({ content: bundle });
          await settled(page);
          expect(errors).toEqual([]);
          expect(await boxes()).toEqual(before);
          const mainBox = await target.boundingBox();
          const main = await page.locator(".k2-figures-main").boundingBox();
          expect(mainBox).toEqual(main);
          await target.focus();
          await settled(page);
          expect(await target.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
          await target.press("Enter");
          await page.waitForFunction(() => window.__figureTarget === "open");
          expect(await page.evaluate(() => window.__figureTarget)).toBe("open");
          await page.getByRole("link", { name: "Monthly report", exact: true }).click();
          await page.waitForFunction(() => location.hash === "#monthly");
          expect(await page.evaluate(() => location.hash)).toBe("#monthly");
          expect(await page.evaluate(() => window.__figureTarget)).toBe("open");
          // The label's point falls inside the figure's one real target, including on the phone.
          const label = await page.locator(".k2-figures-label").boundingBox();
          if (!label) throw new Error("Missing figure label");
          await page.mouse.click(label.x + label.width / 2, label.y + label.height / 2);
          expect(await page.evaluate(() => window.__figureTarget)).toBe("open");
          const invoices = page.getByRole("link", { name: /^Invoices: 16/ });
          await invoices.click({ position: { x: 2, y: 2 } });
          await page.waitForFunction(() => window.__figureTarget === "invoices");
          expect(await page.evaluate(() => window.__figureTarget)).toBe("invoices");
          await page.getByRole("link", { name: "Invoice report", exact: true }).click();
          await page.waitForFunction(() => location.hash === "#invoice-report");
          expect(await page.evaluate(() => location.hash)).toBe("#invoice-report");
          expect(await page.getByRole("link", { name: "Copies: 240", exact: true }).getAttribute("href")).toBe("#copies");
          expect(await page.getByRole("link", { name: "Waiting: 3 jobs", exact: true }).getAttribute("href")).toBe("#waiting");
          if (!dark && locale === "de-DE" && process.env.UI_FEATURE_SHOTS) {
            mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
            await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `figure-details-ready-light-${width}.png`) });
          }
          await page.evaluate(() => window.__figureLoading?.(true));
          await settled(page);
          expect(await boxes()).toEqual(before);
          expect(await target.isVisible()).toBe(false);
          expect(await page.getByRole("link", { name: "Invoice report", exact: true }).count()).toBe(0);
          if (!dark && locale === "de-DE" && process.env.UI_FEATURE_SHOTS)
            await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `figure-details-loading-light-${width}.png`) });
          await page.evaluate(() => window.__figureLoading?.(false));
          await settled(page);
          expect(await boxes()).toEqual(before);
          expect(await target.isVisible()).toBe(true);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      }, 15_000);
