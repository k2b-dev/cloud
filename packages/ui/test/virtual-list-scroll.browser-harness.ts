import { expect } from "bun:test";
import type { CDPSession, Page } from "playwright";
import { browserName, settled } from "./browser";
import { type BuiltList, scroll, scroller, withPage } from "./virtual-list.browser-harness";
import { type ComparedList, everyPlace, type Mode, measuredPlaces, type Pass } from "./virtual-list-comparison";

/** Shows 10,000 rows and draws a first window of them once, so that neither the check nor the comparison counts what only a first scroll costs. */
const warmUpScroll = async (page: Page, mode: Mode, width: number) => {
  await page.evaluate(() => window.__virtual.replace(10000));
  await settled(page);
  // A same-key refresh now preserves hydrated rows. Solid creates its cached DOM templates only on the
  // first client mount, so recycle one window before measuring growth across the remaining 10,000 rows.
  await scroller(page, mode === "table" && width !== 390).evaluate((element) => {
    element.scrollTop = element.clientHeight * 2;
  });
  await settled(page);
  await scroll(page, 0, mode === "table" && width !== 390);
};

/** Chromium runs four times slower, so that a step takes long enough to measure. WebKit has no such setting. */
const slowDown = (cdp: CDPSession) => cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });

/**
 * Scrolls to one place after another, five rows apart, and takes the time of every step, up to the layout of the new rows.
 * A place that does not follow the one before it is reached by a jump, which draws a whole window. The jump and the two steps
 * after it only lead there and are not timed.
 * This is the only ruler: the check and both sides of the comparison use it.
 */
const scrollThrough = (page: Page, mode: Mode, width: number, places: readonly number[]) =>
  page.evaluate(
    async ({ table, phone, places }) => {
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
      for (const [step, place] of places.entries()) {
        const jumps = step > 0 && place !== places[step - 1]! + 1;
        for (const lead of jumps ? [place - 3, place - 2, place - 1] : []) {
          await new Promise<void>((done) =>
            requestAnimationFrame(() => {
              scroller.scrollTop = lead * 5 * rowHeight;
              scroller.dispatchEvent(new Event("scroll"));
              previousRendered = window.__virtual.renderedCells;
              done();
            }),
          );
        }
        await new Promise<void>((done) =>
          requestAnimationFrame(() => {
            const start = performance.now();
            scroller.scrollTop = place * 5 * rowHeight;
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
      return {
        times,
        peak,
        peakRendered,
        missing,
        highestIndex,
        rendered: previousRendered - renderedBefore,
      };
    },
    { table: mode === "table", phone: width === 390, places },
  );

export const checkVirtualScrollBudget = async (page: Page, mode: Mode, width: number, frames: "controlled" | "real") => {
  await warmUpScroll(page, mode, width);
  // The gate drives the same 2,000 five-row scroll steps without waiting for
  // refresh delivery. Nightly runs them on real frames.
  if (frames === "controlled") {
    await page.clock.install({ time: new Date("2026-12-01T12:00:00Z") });
    await page.clock.pauseAt(new Date("2026-12-01T12:00:01Z"));
  }
  const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : undefined;
  if (cdp) {
    if (frames === "real") await slowDown(cdp);
    await cdp.send("HeapProfiler.collectGarbage");
  }
  const baseline = await page.locator("*").count();
  const domBefore = cdp ? await cdp.send("Memory.getDOMCounters") : undefined;
  const heapBefore = cdp ? (await cdp.send("Runtime.getHeapUsage")).usedSize : undefined;
  const [{ times, ...measurement }] = await Promise.all([
    scrollThrough(page, mode, width, everyPlace), // 2,000 controlled 16 ms frames, plus two to flush the return to the start.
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
      // The time decides nothing here, because it says as much about the machine as about the list. The comparison judges it.
      p95: frames === "real" ? times.toSorted((a, b) => a - b)[Math.floor(times.length * 0.95)] : undefined,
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
  expect(nodesAfter).toBeLessThanOrEqual(baseline + 2);
  // Chromium retains 31 non-element Solid marker nodes after the first recycle; 64 bounds that fixed overhead.
  if (domBefore && domAfter) expect(domAfter.nodes).toBeLessThanOrEqual(domBefore.nodes + 64);
  if (heapBefore !== undefined && heapAfter !== undefined) expect(heapAfter).toBeLessThanOrEqual(heapBefore + 2 * 1024 * 1024);
  await cdp?.detach();
};

/** The times of one pass: a fresh page of `list`, warmed up as for the check, scrolled with the same ruler. */
export const timeScroll = async (list: BuiltList, { mode, width }: ComparedList): Promise<Pass> => {
  let measured: number[] = [];
  await withPage(
    { mode, initial: 50, total: 10000 },
    async (page) => {
      const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : undefined;
      if (cdp) await slowDown(cdp);
      await warmUpScroll(page, mode, width);
      const { times, missing, highestIndex } = await scrollThrough(page, mode, width, measuredPlaces);
      await cdp?.detach();
      // The page itself says which build it ran, and it must have done the whole work, or its times say nothing.
      const [css, client] = await page.evaluate(() => [
        document.querySelector("style")?.textContent ?? "",
        [...document.scripts].at(-1)?.textContent ?? "",
      ]);
      expect(css.startsWith(list.css) && client === list.client.replaceAll("</script", "<\\/script")).toBe(true);
      expect(missing).toBe(0);
      expect(highestIndex).toBeGreaterThanOrEqual(9990);
      measured = times;
    },
    width,
    false,
    false,
    list,
  );
  return { folder: list.folder, times: measured };
};
