import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { browserName, launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { LoadingShapeFixture, loadingCases } = await import("../../test/v2-loading-shape.fixture");
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

for (const width of [1440, 390])
  for (const example of loadingCases)
    test(`${example} at ${width}: loading keeps every result row and the block's geometry`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      try {
        const markup = renderToString(() => createComponent(LoadingShapeFixture, { example }));
        await page.route("http://loading-shape.test/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body { margin: 0; } main { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 32px; } @media (max-width: 767px) { main { grid-template-columns: minmax(0, 1fr); } } section { min-width: 0; } [data-state] > h2 { font: var(--k2-t-row); margin: 0 0 16px; } .grid-parent { display: grid; grid-template-columns: minmax(0, 1fr); }</style></head><body class="k2-ui">${markup}</body></html>`,
          });
        });
        await page.goto("http://loading-shape.test/");
        await settled(page);
        const geometry = await page.locator("[data-state] > div > .k2-list").evaluateAll((lists) =>
          lists.map((list) => ({
            height: list.getBoundingClientRect().height,
            rows: Array.from(list.querySelectorAll(".k2-row"), (row) => row.getBoundingClientRect().height),
            lines: Array.from(list.querySelectorAll(".k2-row:first-of-type > :is(.k2-row-l1, .k2-row-l2, .k2-row-l3)"), (line) => ({
              height: line.getBoundingClientRect().height,
              font: getComputedStyle(line).font,
            })),
            // Each line's place in its row, so a line that moves inside a row of the same height is caught too.
            tops: Array.from(list.querySelectorAll(".k2-row"), (row) =>
              Array.from(row.querySelectorAll(":scope > :is(.k2-row-l1, .k2-row-l2, .k2-row-l3)"), (line) => {
                const first = line.querySelector(".k2-row-title") ?? line;
                return first.getBoundingClientRect().top - row.getBoundingClientRect().top;
              }),
            ),
            groups: Array.from(list.querySelectorAll(".k2-list-group, .k2-sh"), (head) => head.getBoundingClientRect().height),
          })),
        );
        const widths = await page
          .locator(".k2-loading .k2-skel")
          .evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().width));
        console.info(JSON.stringify({ engine: browserName, width, example, geometry, widths }));
        expect(geometry).toHaveLength(2);
        expect(Math.abs(geometry[0]!.height - geometry[1]!.height)).toBeLessThanOrEqual(1);
        expect(geometry[0]!.rows).toHaveLength(geometry[1]!.rows.length);
        for (const [index, height] of geometry[0]!.rows.entries())
          expect(Math.abs(height - geometry[1]!.rows[index]!)).toBeLessThanOrEqual(1);
        for (const [index, tops] of geometry[0]!.tops.entries()) {
          expect(tops).toHaveLength(geometry[1]!.tops[index]!.length);
          for (const [line, top] of tops.entries()) expect(Math.abs(top - geometry[1]!.tops[index]![line]!)).toBeLessThanOrEqual(1);
        }
        expect(geometry[0]!.groups).toEqual(geometry[1]!.groups);
        expect(widths.length).toBeGreaterThan(0);
        for (const barWidth of widths) expect(barWidth).toBeGreaterThan(0);
        expect(await page.getByRole("status").count()).toBe(1);
        expect(await page.locator(".k2-loading :is(button, a, input, [tabindex])").count()).toBe(0);
      } finally {
        await page.close();
      }
    });
