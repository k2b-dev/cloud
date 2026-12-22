import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, openDemo, serverMarkup } from "../../test/v2-behavior/harness";
import type {} from "../../test/v2-pending.demo";

const css =
  (await Bun.file(new URL("v2.css", import.meta.url)).text()) +
  "html,body{margin:0}#root{display:flex;height:100dvh}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-pending"), serverMarkup("../v2-pending")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});
const open = (width: number) =>
  openDemo(browser, bundle, css, { markup, width, head: ['document.documentElement.classList.add("k2-ui")'] });

test("inventory, returns and office read down two columns at 760px of section width, with no empty count slot", async () => {
  const page = await open(1440);
  const errors = pageErrors(page);
  try {
    const section = page.locator(".k2-sec");
    for (const sample of ["inventory", "returns", "office", "long"] as const) {
      await page.evaluate((sample) => window.__pendingShow(sample), sample);
      for (const width of [709, 759, 760, 1024]) {
        await section.evaluate((el, w) => {
          (el as HTMLElement).style.width = w + "px";
        }, width);
        await settled(page);
        const geometry = await section.evaluate((el) => {
          const rows = [...el.querySelectorAll(".k2-row")].map((node) => node.getBoundingClientRect());
          const labels = [...el.querySelectorAll(".k2-pending-label")];
          return {
            second: rows[2]!.left > rows[0]!.right - 1,
            ordered: rows[1]!.top > rows[0]!.top,
            overflow: el.scrollWidth - el.clientWidth,
            hints: el.querySelectorAll(".k2-pending-title:not(:has(.k2-pending-count))").length,
            title: labels.every((l) => l.closest(".k2-pending-item")!.getAttribute("title")?.includes(l.textContent!)),
            marks: el.querySelectorAll('[data-k2-part="Mark"]').length,
          };
        });
        expect(geometry).toEqual({
          second: width >= 760,
          ordered: true,
          overflow: 0,
          hints: 1,
          title: true,
          marks: sample === "returns" || sample === "office" ? 3 : 4,
        });
      }
    }
    await page.evaluate(() => window.__pendingShow("none"));
    expect(await section.count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of [1440, 390])
  test(`at ${width} pending work scrolls away above the pinned columns and groups`, async () => {
    const page = await open(width);
    const errors = pageErrors(page);
    try {
      const pane = page.locator(".k2-scroll");
      const before = await page.locator(".k2-pending").boundingBox();
      expect(before?.height).toBeGreaterThan(50);
      await pane.evaluate((el) => {
        el.scrollTop = 1800;
      });
      await settled(page);
      const geometry = await pane.evaluate((scroll) => {
        const box = (s: string) => scroll.querySelector(s)!.getBoundingClientRect();
        const top = scroll.getBoundingClientRect().top;
        const header = box("thead th");
        return {
          work: box(".k2-pending").bottom - top,
          header: header.top - top,
          gap: box("tr[data-group] > td").top - header.bottom,
          rows: scroll.querySelectorAll("tbody tr[data-virtual-index]").length,
          tableScroll: scroll.querySelector(".k2-table-scroll")?.scrollTop,
        };
      });
      expect(geometry.work).toBeLessThan(0);
      expect(Math.abs(geometry.header)).toBeLessThanOrEqual(1);
      expect(Math.abs(geometry.gap)).toBeLessThanOrEqual(1);
      expect(geometry.rows).toBeGreaterThan(5);
      expect(geometry.rows).toBeLessThan(200);
      expect(geometry.tableScroll).toBe(0);

      // Completing the last task changes the scroll owner. The next scroll in either direction
      // must still draw the rows beneath the pointer, even when the work appears again.
      for (const sample of ["none", "office"] as const) {
        await page.evaluate((name) => window.__pendingShow(name), sample);
        await settled(page);
        const owner = sample === "none" ? page.locator(".k2-table-scroll") : pane;
        await owner.evaluate((scroll) => {
          scroll.scrollTop = 5700;
        });
        await settled(page);
        expect(
          await owner.evaluate((scroll) => {
            const box = scroll.getBoundingClientRect();
            return Boolean(document.elementFromPoint(box.left + 120, box.top + 240)?.closest("tbody tr[data-virtual-index]"));
          }),
        ).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 25_000);
