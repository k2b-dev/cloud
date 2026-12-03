import { expect } from "bun:test";
import type { Page } from "playwright";
import { browserName, settled } from "./browser";
import { scroll, scroller } from "./virtual-list.browser-harness";

export const checkVirtualScrollBudget = async (page: Page, mode: "list" | "table", width: number, frames: "controlled" | "real") => {
  await page.evaluate(() => window.__virtual.replace(10000));
  await settled(page);
  // A same-key refresh now preserves hydrated rows. Solid creates its cached DOM templates only on the
  // first client mount, so recycle one window before measuring growth across the remaining 10,000 rows.
  await scroller(page, mode === "table" && width !== 390).evaluate((element) => {
    element.scrollTop = element.clientHeight * 2;
  });
  await settled(page);
  await scroll(page, 0, mode === "table" && width !== 390);
  // The gate drives the same 2,000 five-row scroll steps without waiting for
  // refresh delivery. Nightly measures real frames and keeps the 16.7 ms target.
  if (frames === "controlled") {
    await page.clock.install({ time: new Date("2026-12-01T12:00:00Z") });
    await page.clock.pauseAt(new Date("2026-12-01T12:00:01Z"));
  }
  const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : undefined;
  if (cdp) {
    if (frames === "real") await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await cdp.send("HeapProfiler.collectGarbage");
  }
  const baseline = await page.locator("*").count();
  const domBefore = cdp ? await cdp.send("Memory.getDOMCounters") : undefined;
  const heapBefore = cdp ? (await cdp.send("Runtime.getHeapUsage")).usedSize : undefined;
  const measuring = page.evaluate(
    async ({ table, phone }) => {
      const scroller = document.querySelector<HTMLElement>(table && !phone ? ".k2-table-scroll" : ".k2-pane > .k2-scroll")!;
      const selector = table ? (phone ? ".k2-table-phone [data-virtual-index]" : "tbody tr[data-virtual-index]") : ".k2-virtual-item";
      const rowHeight = document.querySelector(selector)!.getBoundingClientRect().height;
      const times: number[] = [];
      let peak = 0;
      let peakRendered = 0;
      let missing = 0;
      let highestIndex = -1;
      const renderedBefore = window.__virtual.renderedCells;
      let previousRendered = renderedBefore;
      for (let step = 0; step < 2000; step++) {
        await new Promise<void>((done) =>
          requestAnimationFrame(() => {
            const start = performance.now();
            scroller.scrollTop = step * 5 * rowHeight;
            scroller.dispatchEvent(new Event("scroll"));
            const rows = document.querySelectorAll(selector);
            const first = rows[0];
            const last = rows[rows.length - 1];
            const lastBox = last?.getBoundingClientRect();
            peak = Math.max(peak, rows.length);
            times.push(performance.now() - start);
            const firstIndex = Number(first?.getAttribute("data-virtual-index") ?? -1);
            const lastIndex = Number(last?.getAttribute("data-virtual-index") ?? -1);
            highestIndex = Math.max(highestIndex, lastIndex);
            const viewport = scroller.getBoundingClientRect();
            // Every sampled frame must cover the viewport with the current rows,
            // not merely retain a small but stale DOM window.
            if (
              !first ||
              !last ||
              lastIndex - firstIndex + 1 !== rows.length ||
              first.getBoundingClientRect().top > viewport.top + (table && !phone ? 40 : 2) ||
              !lastBox ||
              lastBox.bottom < viewport.bottom - 2
            )
              missing++;
            peakRendered = Math.max(peakRendered, window.__virtual.renderedCells - previousRendered);
            previousRendered = window.__virtual.renderedCells;
            done();
          }),
        );
      }
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event("scroll"));
      times.sort((a, b) => a - b);
      return {
        p95: times[Math.floor(times.length * 0.95)]!,
        peak,
        peakRendered,
        missing,
        highestIndex,
        rendered: previousRendered - renderedBefore,
      };
    },
    { table: mode === "table", phone: width === 390 },
  );
  const [measurement] = await Promise.all([
    measuring, // 2,000 controlled 16 ms frames, plus two to flush the return to the start.
    frames === "controlled" ? page.clock.runFor(32_032) : Promise.resolve(),
  ]);
  if (frames === "controlled") await page.clock.resume();
  await settled(page);
  if (cdp) await cdp.send("HeapProfiler.collectGarbage");
  const nodesAfter = await page.locator("*").count();
  const domAfter = cdp ? await cdp.send("Memory.getDOMCounters") : undefined;
  const heapAfter = cdp ? (await cdp.send("Runtime.getHeapUsage")).usedSize : undefined;
  console.info(
    "virtual budget",
    JSON.stringify({
      engine: browserName,
      frames,
      mode,
      width,
      ...measurement,
      p95: frames === "real" ? measurement.p95 : undefined,
      baseline,
      nodesAfter,
      heapBefore,
      heapAfter,
      domBefore,
      domAfter,
    }),
  );
  // 800 px / 40 px + two four-row overscans + one partial row + two retained rows = 31.
  expect(measurement.peak).toBeLessThanOrEqual(31);
  expect(measurement.peakRendered).toBeLessThanOrEqual(5);
  expect(measurement.missing).toBe(0);
  expect(measurement.highestIndex).toBeGreaterThanOrEqual(9990);
  expect(measurement.rendered).toBeGreaterThanOrEqual(9900);
  if (frames === "real") expect(measurement.p95).toBeLessThanOrEqual(16.7);
  expect(nodesAfter).toBeLessThanOrEqual(baseline + 2);
  // Chromium retains 31 non-element Solid marker nodes after the first recycle; 64 bounds that fixed overhead.
  if (domBefore && domAfter) expect(domAfter.nodes).toBeLessThanOrEqual(domBefore.nodes + 64);
  if (heapBefore !== undefined && heapAfter !== undefined) expect(heapAfter).toBeLessThanOrEqual(heapBefore + 2 * 1024 * 1024);
  await cdp?.detach();
};
