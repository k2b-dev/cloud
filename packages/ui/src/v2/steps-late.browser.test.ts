import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { StepsLateFixture } = await import("../../test/v2-steps-late.fixture");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});
for (const width of [1440, 390])
  for (const theme of ["light", "dark"])
    test(`${width}, ${theme}: an overdue step has an amber warning and a spoken reason, without changing its mark`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        const markup = renderToString(() => createComponent(StepsLateFixture, {}));
        expect(markup).toContain("14 days overdue; waiting for the customer's approval");
        expect(markup).toContain('data-state="late"');
        await page.route("http://steps-late.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          return path !== "/"
            ? route.fulfill({ path: resolve(import.meta.dir, "../../dist", `.${path}`) })
            : route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}.frame{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui" data-theme="${theme}"><div class="frame">${markup}</div></body></html>`,
              });
        });
        await page.goto("http://steps-late.test/");
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        await settled(page);
        const late = page.locator('.k2-step[data-state="late"]');
        expect(await late.getAttribute("aria-current")).toBe(null);
        expect(await late.locator('.k2-icon[data-name="check"]').count()).toBe(0);
        expect(await late.locator('.k2-icon[data-name="exclamation-mark"]').count()).toBe(1);
        expect(await late.textContent()).toContain("14 days overdue");
        expect(await page.locator('.k2-step[aria-current="step"]').textContent()).toContain("Checked");
        const measured = await late.evaluate((step) => {
          const mark = step.querySelector(".k2-step-mark")!;
          const probe = document.createElement("span");
          probe.style.color = "var(--k2-warn-ink)";
          step.append(probe);
          const ink = getComputedStyle(probe).color;
          probe.remove();
          const marks = [...step.parentElement!.querySelectorAll(".k2-step-mark")].map((mark) => {
            const r = mark.getBoundingClientRect();
            return [r.width, r.height];
          });
          const box = step.getBoundingClientRect();
          const text = step.querySelector(".k2-t-meta")!.getBoundingClientRect();
          return {
            ink,
            colour: getComputedStyle(mark).color,
            marks,
            inside: text.right <= box.right + 1 && text.bottom <= box.bottom + 1,
            horizontal: step.parentElement!.getBoundingClientRect().width > 600,
          };
        });
        expect(measured.colour).toBe(measured.ink);
        expect(measured.marks).toEqual([
          [20, 20],
          [20, 20],
          [20, 20],
          [20, 20],
        ]);
        expect(measured.inside).toBe(true);
        expect(measured.horizontal).toBe(width === 1440);
      } finally {
        await page.close();
      }
    });
