import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-popover-value.client";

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
  const file = resolve(mkdtempSync(resolve(tmpdir(), "popover-value-")), "server.js");
  await Bun.write(file, await bundleV2Entry("v2-popover-value.server.tsx", "ssr"));
  ({ render: server } = await import(file));
  [browser, bundle] = await Promise.all([launchBrowser(), bundleV2Entry("v2-popover-value.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("server field-value markup names its native trigger and renders no open picker", () => {
  const { html } = server();
  expect(html.match(/data-field-value/g)).toHaveLength(3);
  expect(html).toContain('aria-invalid="true"');
  expect(html).toContain("disabled");
  expect(html).not.toContain("Search destinations");
});

for (const width of [1440, 390])
  for (const dark of [false, true])
    test(`field-value popover: SSR, focus, selection and locking at ${width} ${dark ? "dark" : "light"}`, async () => {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        colorScheme: dark ? "dark" : "light",
        reducedMotion: "reduce",
        hasTouch: width === 390,
        isMobile: width === 390,
      });
      const errors = pageErrors(page);
      try {
        const { html, script } = server();
        await page.setContent(
          `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${fonts}\n${css}</style><style>body{margin:0}#root{display:flex;height:100vh}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
        );
        await settled(page);
        const trigger = page.getByRole("button", { name: /^Destination North coast/ });
        const before = await trigger.boundingBox();
        expect(before?.height).toBeCloseTo(width === 390 ? 44 : 36, 2);
        await page.getByText("Destination", { exact: true }).click();
        expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);
        const id = await trigger.getAttribute("id");
        expect(await page.locator(`[id="${id}"]`).count()).toBe(1);
        await page.addScriptTag({ content: bundle });
        await settled(page);
        expect(await trigger.boundingBox()).toEqual(before);
        expect(await trigger.getAttribute("aria-describedby")).toBeTruthy();
        expect(await page.getByRole("button", { name: "Return destination Choose a destination" }).getAttribute("aria-invalid")).toBe(
          "true",
        );
        expect(await page.getByRole("button", { name: "Archived destination Old town workshop" }).isDisabled()).toBe(true);
        expect(
          await trigger.evaluate((el) => {
            const parent = el.parentElement!;
            const css = getComputedStyle(parent);
            return Math.abs(
              el.getBoundingClientRect().width -
                parent.getBoundingClientRect().width +
                parseFloat(css.paddingLeft) +
                parseFloat(css.paddingRight),
            );
          }),
        ).toBeLessThan(1);
        if (width === 390)
          expect(await trigger.locator(".k2-btn-label > span").evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
        if (!dark && process.env.UI_FEATURE_SHOTS) {
          mkdirSync(process.env.UI_FEATURE_SHOTS, { recursive: true });
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `popover-value-ready-light-${width}.png`) });
        }
        await trigger.press("Enter");
        const search = page.getByRole("textbox", { name: "Search destinations", exact: true });
        await search.waitFor();
        await settled(page);
        expect(await search.getAttribute("id")).not.toBe(id);
        expect(await page.locator(`[id="${id}"]`).count()).toBe(1);
        if (!dark && process.env.UI_FEATURE_SHOTS)
          await page.screenshot({ path: resolve(process.env.UI_FEATURE_SHOTS, `popover-value-open-light-${width}.png`) });
        await page.keyboard.press("Escape");
        await search.waitFor({ state: "detached" });
        expect(await trigger.evaluate((el) => el === document.activeElement)).toBe(true);
        await trigger.press("Space");
        await search.waitFor();
        await page.getByRole("button", { name: "Use harbour workshop" }).click();
        await search.waitFor({ state: "detached" });
        const chosen = page.getByRole("button", { name: "Destination Harbour workshop", exact: true });
        expect(await chosen.boundingBox()).toEqual(before);
        await chosen.click();
        await search.waitFor();
        await page.evaluate(() => window.__popoverLock?.(true));
        await search.waitFor({ state: "detached" });
        expect(await chosen.isDisabled()).toBe(true);
        await page.evaluate(() => window.__popoverLock?.(false));
        await settled(page);
        expect(await chosen.getAttribute("aria-expanded")).toBe("false");
        await chosen.click();
        await search.waitFor();
        await page.mouse.click(width / 2, 4);
        await search.waitFor({ state: "detached" });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 15_000);
