import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-facts-stacked.fixture";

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
const temp = mkdtempSync(resolve(tmpdir(), "ui-facts-stacked-"));
beforeAll(async () => {
  const file = resolve(temp, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-facts-stacked.server.tsx", "ssr"));
  ({ render: server } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-facts-stacked.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`${width} ${dark ? "dark" : "light"}: stacked semantic pairs retain geometry through hydration and loading`, async () => {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        hasTouch: width === 390,
        colorScheme: dark ? "dark" : "light",
      });
      const errors = pageErrors(page);
      try {
        const { html, script } = server();
        await page.route("http://ui.test/", (route) =>
          route.fulfill({
            contentType: "text/html; charset=utf-8",
            body: `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh;max-width:420px}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
          }),
        );
        await page.goto("http://ui.test/");
        await settled(page);
        const geometry = () =>
          page.locator(".k2-fact-pair > :is(dt,dd)").evaluateAll((els) =>
            els.map((el) => {
              const r = el.getBoundingClientRect();
              return [r.x, r.y, r.width, r.height];
            }),
          );
        const before = await geometry();
        await page.addScriptTag({ content: bundle });
        await settled(page);
        expect(await geometry()).toEqual(before);
        const pairs = await page.locator(".k2-fact-pair").evaluateAll((els) =>
          els.map((el) => {
            const dt = el.querySelector("dt")!;
            const dd = el.querySelector("dd")!;
            const list = el.closest("dl")!;
            const edge = list.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(list).paddingRight);
            const end = el.querySelector(".k2-fact-end");
            return {
              labelBottom: dt.getBoundingClientRect().bottom,
              valueTop: dd.getBoundingClientRect().top,
              labelX: dt.getBoundingClientRect().left,
              valueX: dd.getBoundingClientRect().left,
              right: dd.getBoundingClientRect().right,
              edge,
              endRight: end?.getBoundingClientRect().right,
              termLine: getComputedStyle(dt).borderTopWidth,
              valueLine: getComputedStyle(dd).borderTopWidth,
              pairLine: getComputedStyle(el).borderTopWidth,
              lined: list.hasAttribute("data-lines"),
              first: el === list.firstElementChild,
              overflow: [...el.querySelectorAll<HTMLElement>(".k2-fact-value")].some((value) => value.scrollWidth > value.clientWidth + 1),
            };
          }),
        );
        for (const pair of pairs) {
          expect(pair.valueTop - pair.labelBottom).toBe(2);
          expect(pair.labelX).toBe(pair.valueX);
          expect(pair.right).toBe(pair.edge);
          if (pair.endRight !== undefined) expect(pair.endRight).toBe(pair.edge);
          expect([pair.termLine, pair.valueLine]).toEqual(["0px", "0px"]);
          expect(Number.parseFloat(pair.pairLine) > 0).toBe(pair.lined && !pair.first);
          expect(pair.overflow).toBe(false);
        }
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `facts-stacked-after-light-${width}.png`) });
        }
        await page.getByRole("button", { name: "Edit contact" }).press("Enter");
        expect(await page.evaluate(() => window.__factsEdited)).toBe(1);
        await page.evaluate(() => window.__factsLoading?.(true));
        await settled(page);
        expect(await geometry()).toEqual(before);
        expect(await page.locator(".k2-facts[aria-busy=true]").count()).toBe(2);
        expect(await page.locator(".k2-fact-main button").isDisabled()).toBe(true);
        await page.evaluate(() => window.__factsLoading?.(false));
        await settled(page);
        expect(await geometry()).toEqual(before);
        expect(await page.locator(".k2-fact-main button").isDisabled()).toBe(false);
        await page.evaluate(() => window.__factsStacked?.(false));
        await settled(page);
        expect(await page.locator("[data-stacked]").count()).toBe(0);
        if (!dark && process.env.UI_FEATURE_SHOTS)
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `facts-stacked-before-light-${width}.png`) });
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30000);
