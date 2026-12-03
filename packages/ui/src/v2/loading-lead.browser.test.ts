import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { List, Loading, Row } = await import("./index");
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
  for (const lines of [1, 2, 3] as const)
    for (const lead of [undefined, "mark", "avatar"] as const)
      test(`${width}, ${lines} lines, ${lead ?? "no lead"}: loading reserves the loaded row geometry`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        try {
          const names =
            lines === 1
              ? (["Workshop"] as const)
              : lines === 2
                ? (["Workshop", "Ready for review"] as const)
                : (["Workshop", "Ready for review", "Two open tasks"] as const);
          const markup = renderToString(() => [
            createComponent(Loading, { rows: 1, lines, lead }),
            createComponent(List, {
              label: "Loaded",
              get children() {
                return createComponent(Row, {
                  lines: names,
                  mark: lead === "mark" ? { icon: "folder", color: "#0f766e" } : undefined,
                  avatar: lead === "avatar" ? { name: "Alex Turner" } : undefined,
                });
              },
            }),
          ]);
          await page.route("http://k2-loading.test/**", async (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
            return route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><style>${css}</style></head><body class="k2-ui">${markup}</body></html>`,
            });
          });
          await page.goto("http://k2-loading.test/");
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          await settled(page);
          const geometry = await page.locator(".k2-row").evaluateAll((rows) =>
            rows.map((row) => {
              const box = row.getBoundingClientRect();
              const lead = row.querySelector(".k2-row-lead > :is(.k2-mk, .k2-av)")?.getBoundingClientRect();
              return {
                height: box.height,
                lead: lead ? [lead.x - box.x, lead.y - box.y, lead.width, lead.height] : null,
                text: [".k2-row-l1", ".k2-row-l2", ".k2-row-l3"].flatMap((selector) => {
                  const line = row.querySelector(selector)?.getBoundingClientRect();
                  return line ? [[line.x - box.x, line.y - box.y, line.height]] : [];
                }),
              };
            }),
          );
          expect(geometry).toHaveLength(2);
          expect(geometry[0]).toEqual(geometry[1]);
          expect(await page.getByRole("status").textContent()).toBeTruthy();
          expect(await page.locator(".k2-loading > .k2-row").getAttribute("aria-hidden")).toBe("true");
        } finally {
          await page.close();
        }
      });
