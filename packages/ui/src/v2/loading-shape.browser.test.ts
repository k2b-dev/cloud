import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { browserName, launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { LoadingShapeFixture, PhoneLoadingFixture, loadingCases, phoneLoadingCases } = await import("../../test/v2-loading-shape.fixture");
const isPhoneCase = (
  example: (typeof loadingCases)[number] | (typeof phoneLoadingCases)[number],
): example is (typeof phoneLoadingCases)[number] => phoneLoadingCases.some((phone) => phone === example);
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
  for (const example of [...loadingCases, ...(width === 390 ? phoneLoadingCases : [])])
    test(`${example} at ${width}: loading keeps every result row and the block's geometry`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      try {
        const markup = renderToString(() =>
          isPhoneCase(example) ? createComponent(PhoneLoadingFixture, { example }) : createComponent(LoadingShapeFixture, { example }),
        );
        await page.route("http://loading-shape.test/**", async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body { margin: 0; } main { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 32px; } @media (max-width: 1023px) { main { grid-template-columns: minmax(0, 1fr); } } section { min-width: 0; } [data-state] > h2 { font: var(--k2-t-row); margin: 0 0 16px; } .grid-parent { display: grid; grid-template-columns: minmax(0, 1fr); }</style></head><body class="k2-ui">${markup}</body></html>`,
          });
        });
        await page.goto("http://loading-shape.test/");
        await settled(page);
        const geometry = await page.locator("[data-state] > div > .k2-list, .k2-table-phone > .k2-list").evaluateAll((lists) =>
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
        expect(geometry[0]!.height).toBeGreaterThan(0);
        expect(geometry[0]!.height).toBe(geometry[1]!.height);
        expect(geometry[0]!.rows).toHaveLength(geometry[1]!.rows.length);
        for (const [index, height] of geometry[0]!.rows.entries()) expect(height).toBe(geometry[1]!.rows[index]!);
        for (const [index, tops] of geometry[0]!.tops.entries()) {
          expect(tops).toHaveLength(geometry[1]!.tops[index]!.length);
          for (const [line, top] of tops.entries()) expect(Math.abs(top - geometry[1]!.tops[index]![line]!)).toBeLessThanOrEqual(1);
        }
        expect(geometry[0]!.groups).toEqual(geometry[1]!.groups);
        expect(widths.length).toBeGreaterThan(0);
        for (const barWidth of widths) expect(barWidth).toBeGreaterThan(0);
        expect(await page.getByRole("status").filter({ visible: true }).count()).toBe(1);
        const controls = page.locator(".k2-loading :is(button, a, input, [tabindex])");
        expect(await controls.filter({ visible: true }).count()).toBe(0);
        expect(await controls.evaluateAll((elements) => elements.every((element) => element.closest("[inert]")))).toBe(true);
        if (example.startsWith("table-")) {
          const loading = page.locator('[data-state="loading"] .k2-table-phone');
          expect(await loading.locator('.k2-row:not([aria-hidden="true"]):visible').count()).toBe(0);
          expect(await loading.locator('[data-k2-part="Loading"]').count()).toBe(example.endsWith("-grouped") ? 0 : 1);
          const slots = await loading
            .locator(".k2-row")
            .evaluateAll((rows) =>
              rows.map((row) => ({ time: row.hasAttribute("data-time"), marks: !!row.querySelector(".k2-row-marks") })),
            );
          const loadedSlots = await page
            .locator('[data-state="loaded"] .k2-table-phone .k2-row')
            .evaluateAll((rows) =>
              rows.map((row) => ({ time: row.hasAttribute("data-time"), marks: !!row.querySelector(".k2-row-marks") })),
            );
          expect(slots).toEqual(loadedSlots);
          // the bars of the time and the marks end on one edge, as the loaded row's do
          const edges = await loading.locator(".k2-row").evaluateAll((rows) =>
            rows.flatMap((row) => {
              const time = row.querySelector(".k2-row-time > .k2-skel")?.getBoundingClientRect().right;
              const marks = row.querySelector(".k2-row-marks > .k2-skel")?.getBoundingClientRect().right;
              return time !== undefined && marks !== undefined ? [Math.abs(time - marks)] : [];
            }),
          );
          for (const edge of edges) expect(edge).toBeLessThanOrEqual(0.5);
          // a time of 0 shows; an empty text, and marks that draw nothing, keep no place in either state
          if (example === "table-slots")
            expect(slots).toEqual([
              { time: true, marks: false },
              { time: false, marks: false },
              { time: false, marks: false },
            ]);
          if (example.startsWith("table-select")) {
            const positions = (state: "loading" | "loaded") =>
              page.locator(`[data-state="${state}"] .k2-table-phone .k2-row`).evaluateAll((rows) =>
                rows.map((row) => {
                  const left = (selector: string) => row.querySelector(selector)?.getBoundingClientRect().left;
                  const box = row.querySelector(".k2-row-lead > .k2-mark > :is(.k2-skel, .k2-check)")?.getBoundingClientRect();
                  return {
                    box: box && [box.left, box.top - row.getBoundingClientRect().top, box.width, box.height],
                    picture: left(".k2-row-lead > .k2-mk"),
                    text: left(".k2-row-l1"),
                  };
                }),
              );
            const result = await positions("loaded");
            expect(result).toHaveLength(3);
            expect(result.every((item) => item.box?.[2] === 16 && (item.picture !== undefined) === (example === "table-select"))).toBe(
              true,
            );
            expect(await positions("loading")).toEqual(result);
            expect(await loading.locator(".k2-row-lead :is(input, button, a, [tabindex])").count()).toBe(0);
          }
          const leads = await loading
            .locator(".k2-row")
            .evaluateAll((rows) =>
              rows.map((row) => (row.hasAttribute("data-avatar") ? "avatar" : row.hasAttribute("data-mark") ? "mark" : null)),
            );
          expect(leads).toEqual(
            example === "table-mixed"
              ? ["mark", "avatar", "avatar"]
              : Array.from({ length: geometry[0]!.rows.length }, () =>
                  example === "table-avatar" ? "avatar" : example === "table-mark" || example === "table-select" ? "mark" : null,
                ),
          );
          const ends = await loading
            .locator(".k2-row-marks > .k2-skel[data-over]")
            .evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().right - bar.parentElement!.getBoundingClientRect().right));
          for (const end of ends) expect(end).toBe(0);
          if (example === "table-interactive") {
            expect(await controls.count()).toBe(3);
            expect(
              await controls.first().evaluate((element) => {
                if (element instanceof HTMLElement) element.focus();
                return document.activeElement === element;
              }),
            ).toBe(false);
            const loaded = page.locator('[data-state="loaded"] .k2-table-phone button').first();
            await loaded.focus();
            expect(await loaded.evaluate((element) => document.activeElement === element)).toBe(true);
          }
        }
      } finally {
        await page.close();
      }
    });

// Forced colours drop every gradient a page draws: each placeholder bar, also a row's bar of two lines on the phone
// and a mark's square, keeps its shape in the system's grey (one ink, `--k2-skel-ink`).
// WebKit has no forced colours to emulate
test.skipIf(browserName === "webkit")(
  "forced colours at 390: every placeholder bar, of one line or of two, stays drawn in the system's grey",
  async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 }, reducedMotion: "reduce" });
    try {
      await page.emulateMedia({ forcedColors: "active" });
      const markup = renderToString(() => createComponent(LoadingShapeFixture, { example: "venue" }));
      await page.route("http://loading-shape.test/**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>body { margin: 0; }</style></head><body class="k2-ui">${markup}</body></html>`,
        });
      });
      await page.goto("http://loading-shape.test/");
      await settled(page);
      const found = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "GrayText";
        document.body.append(probe);
        const grey = getComputedStyle(probe).color;
        probe.remove();
        return {
          grey,
          bars: [...document.querySelectorAll<HTMLElement>(".k2-loading .k2-skel")].map((bar) => {
            const style = getComputedStyle(bar);
            const lines = Math.round(bar.getBoundingClientRect().height / Number.parseFloat(style.lineHeight));
            return { lines, drawn: `${style.backgroundImage} ${style.backgroundColor}`.includes(grey), adjust: style.forcedColorAdjust };
          }),
        };
      });
      expect(found.bars.length).toBeGreaterThan(0);
      // the venue's second line takes two lines on the phone: its bar is drawn on both
      expect(found.bars.some((bar) => bar.lines === 2)).toBe(true);
      for (const bar of found.bars) expect(bar).toMatchObject({ drawn: true, adjust: "none" });
    } finally {
      await page.close();
    }
  },
);
