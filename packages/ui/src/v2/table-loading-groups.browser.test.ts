import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
// `TABLE_LOADING_SHOTS=<dir>` keeps a picture of each grouped table while it loads again (light, not virtual).
const shots = process.env.TABLE_LOADING_SHOTS;
let browser: Browser;
let client: string;
beforeAll(async () => {
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-table-loading-groups.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const read = (page: Page) =>
  page.locator(".k2-table-scroll:visible, .k2-table-phone:visible").evaluate((place) => ({
    height: (place.querySelector("table") ?? place).getBoundingClientRect().height,
    groups: Array.from(place.querySelectorAll("tr[data-group], .k2-bar"), (head) => ({
      text: head.textContent,
      line: getComputedStyle(head.querySelector("td") ?? head).borderBottomColor,
      height: head.getBoundingClientRect().height,
      retained: head.hasAttribute("data-before"),
    })),
    rows: Array.from(place.querySelectorAll("tbody tr:not([data-group]), .k2-row"), (row) => row.getBoundingClientRect().height),
  }));

for (const width of [1440, 390])
  for (const [virtual, sticky] of [
    [false, true],
    [true, true],
    [true, false],
  ] as const)
    for (const plain of [false, true])
      test(`${width}, virtual=${virtual}, sticky=${sticky}, plain=${plain}: loading preserves group heads and height`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
        const errors = pageErrors(page);
        try {
          await page.route("http://table-loading-groups.test/**", async (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
            return route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
            });
          });
          const query = new URLSearchParams({ ...(plain ? { plain: "" } : {}), ...(virtual ? { virtual: "" } : {}) });
          if (plain && virtual && sticky) query.set("many", "");
          if (!sticky) query.set("nosticky", "");
          await page.goto(`http://table-loading-groups.test/?${query}`);
          await page.addScriptTag({ content: client });
          await settled(page);
          await page.locator("tr[data-group], .k2-table-phone .k2-bar").evaluateAll((heads) => {
            for (const head of heads) head.setAttribute("data-before", "");
          });
          const loadingRows = page.locator(width === 1440 ? ".k2-table-scroll tr[data-loading]" : ".k2-table-phone .k2-skel");
          const loaded = await read(page);
          if (query.has("many")) expect(loaded.rows.length).toBeLessThan(120);
          const picture =
            shots && !plain && !virtual ? (state: string) => join(shots, `table-loading-groups-${state}-light-${width}.png`) : undefined;
          if (picture) {
            mkdirSync(shots ?? "", { recursive: true });
            await page.screenshot({ path: picture("loaded") });
          }
          await page.getByRole("button", { name: "Toggle loading" }).click();
          await settled(page);
          if (picture) await page.screenshot({ path: picture("loading") });
          const loading = await read(page);
          console.info(JSON.stringify({ engine: browserName, width, example: "table-groups", loaded, loading }));
          expect((await page.getByRole("status").allTextContents()).filter(Boolean)).toHaveLength(1);
          expect(await loadingRows.count()).toBeGreaterThan(0);
          expect(loaded.groups).toHaveLength(plain ? 0 : 2);
          for (const group of loaded.groups) {
            expect(group.height).toBe(36);
            expect(group.line).toBe("rgb(232, 234, 237)");
          }
          expect(loading.groups).toEqual(loaded.groups);
          expect(loading.height).toBe(loaded.height);
          expect(loading.rows).toHaveLength(loaded.rows.length);
          for (const [index, height] of loading.rows.entries()) expect(height).toBe(loaded.rows[index]!);
          const bars = await page
            .locator(".k2-table-scroll:visible .k2-skel, .k2-table-phone:visible .k2-skel")
            .evaluateAll((bars) => bars.map((bar) => bar.getBoundingClientRect().width));
          expect(bars.length).toBeGreaterThan(0);
          for (const width of bars) expect(width).toBeGreaterThan(0);
          // the kept group heads are the old result's: their place stays, their words, count and action are a bar,
          // seen by no one and out of reach (look: loading draws no group head's words)
          const heads = await page
            .locator(".k2-table-scroll:visible tr[data-group] .k2-group-row, .k2-table-phone:visible .k2-bar .k2-group-row")
            .evaluateAll((heads) =>
              heads.map((head) => {
                const shown = Array.from(head.querySelectorAll("*"), (part) => part as HTMLElement).filter(
                  (part) => part.matches(":not(.k2-skel)") && part.checkVisibility({ visibilityProperty: true }),
                );
                // the room of the words, count and action: everything in the head but the bar
                const parts = Array.from(head.childNodes)
                  .filter((part) => !(part instanceof Element && part.matches(".k2-skel")))
                  .flatMap((part) => {
                    const range = document.createRange();
                    range.selectNode(part);
                    return Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
                  });
                const left = Math.min(...parts.map((rect) => rect.left));
                const room = { left, width: Math.max(...parts.map((rect) => rect.right)) - left };
                const bar = head.querySelector(":scope > .k2-skel[data-over]")?.getBoundingClientRect();
                return {
                  seen: getComputedStyle(head).visibility !== "hidden" || shown.length > 0,
                  bar: bar
                    ? { visible: head.querySelector(".k2-skel")!.checkVisibility({ visibilityProperty: true }), width: bar.width }
                    : null,
                  room: room.width,
                  left: bar ? Math.round(bar.left - room.left) : null,
                };
              }),
            );
          expect(heads).toHaveLength(plain ? 0 : 2);
          for (const head of heads) {
            expect(head.seen).toBe(false);
            expect(head.bar?.visible).toBe(true);
            // one bar over the words, count and action, from their first letter
            expect(head.left).toBe(0);
            expect(Math.abs((head.bar?.width ?? 0) - head.room)).toBeLessThanOrEqual(1);
          }
          expect(await page.getByRole("button", { name: "Open day" }).count()).toBe(0);
          await page.getByRole("button", { name: "Toggle loading" }).click();
          await settled(page);
          expect(await loadingRows.count()).toBe(0);
          expect(await read(page)).toEqual(loaded);
          // loaded again: the heads are seen and their action is in reach
          expect(await page.locator(".k2-group-row[data-held], .k2-group-row > .k2-skel").count()).toBe(0);
          expect(await page.getByRole("button", { name: "Open day" }).count()).toBe(plain ? 0 : 2);
          // Separate events: a refetch supplies new rows before it clears loading.
          await page.getByRole("button", { name: "Toggle loading" }).click();
          await page.getByRole("button", { name: "Replace rows" }).click();
          await settled(page);
          expect(await loadingRows.count()).toBeGreaterThan(0);
          await page.getByRole("button", { name: "Toggle loading" }).click();
          await settled(page);
          expect(await loadingRows.count()).toBe(0);
          expect(
            await page
              .locator(".k2-table-scroll:visible, .k2-table-phone:visible")
              .getByText("Visitor guide revised", { exact: true })
              .count(),
          ).toBeGreaterThan(0);
          if (plain) {
            await page.getByRole("button", { name: "Toggle loading" }).click();
            await page.getByRole("button", { name: "Clear rows" }).click();
            await settled(page);
            expect(await loadingRows.count()).toBeGreaterThan(0);
            if (width === 390) {
              const phone = page.locator(".k2-table-phone");
              expect(await phone.locator('.k2-row[data-lines="2"]:visible').count()).toBe(3);
              expect(await phone.locator(".k2-row-time, .k2-row-marks").count()).toBe(0);
              await page.getByRole("button", { name: "Replace rows" }).click();
              await settled(page);
              expect(await phone.locator(".k2-row-time").count()).toBe(3);
              expect(await phone.locator(".k2-row-marks").count()).toBe(3);
            }
          }
          expect(errors).toEqual([]);
        } finally {
          await page.close();
        }
      });
