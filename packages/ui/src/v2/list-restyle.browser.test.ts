import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, settled } from "../../test/browser";
import type { VirtualScene } from "../../test/v2-virtual.fixture";
import { scroller, withPage } from "../../test/virtual-list.browser-harness";

// A scroll step of a long list styles the rows that come and leaves the rows that stay alone (#7936). One rule can break
// that for every list of every application: Chromium joins the targets of all rules like `.a:has(…) > .b` in the sheet,
// and when a row comes or goes, it styles each `.b` in the list again. Nothing looks wrong then, and a step takes longer.
// So this counts the elements that the browser styles. It says the same on every machine, and only Chromium tells it.

const steps = 10;
/** How many rows a step brings. */
const rows = 5;

/**
 * Scrolls ten steps and returns how many elements the browser styled, how many of them came into the page, and how many
 * rows stayed, added up over the steps. It counts each element: the sum in `UpdateLayoutTree` leaves out what stands in a
 * container (`container-type`), and so most of a list.
 */
const overSteps = async (page: Page, wide: boolean) => {
  const cdp = await page.context().newCDPSession(page);
  let styled = 0;
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const { name, args } of value as { name?: string; args?: { data?: { pseudoId?: number } } }[])
      if (name === "StyleResolver::ResolveStyle" && !args?.data?.pseudoId) styled++;
  });
  await cdp.send("Tracing.start", {
    categories: "disabled-by-default-devtools.timeline.invalidationTracking",
    transferMode: "ReportEvents",
  });
  const counted = await scroller(page, wide).evaluate(
    async (view, { steps, rows }) => {
      const drawn = () => [...view.querySelectorAll<HTMLElement>("[data-virtual-index]")].filter((row) => row.getClientRects().length);
      const height = drawn()[0]!.getBoundingClientRect().height;
      const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      let came = 0;
      let stayed = 0;
      for (let step = 0; step < steps; step++) {
        const before = new Set(view.querySelectorAll("*"));
        view.scrollTop += rows * height;
        await frame();
        for (const element of view.querySelectorAll("*")) if (!before.has(element)) came++;
        stayed += drawn().filter((row) => before.has(row)).length;
      }
      return { came, stayed };
    },
    { steps, rows },
  );
  const complete = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
  await cdp.send("Tracing.end");
  await complete;
  await cdp.detach();
  return { styled, ...counted };
};

const lists: [name: string, scene: Omit<VirtualScene, "initial" | "total">, width: number][] = [
  ["a list", { mode: "list" }, 1440],
  ["a list on the phone", { mode: "list" }, 390],
  ["a table", { mode: "table" }, 1440],
  ["a table on the phone", { mode: "table" }, 390],
  ["a table of two lines with a menu in each row, on the phone", { mode: "table", lines: 2, menus: true }, 390],
];

describe.skipIf(browserName !== "chromium")("a scroll step styles no part of a row that stays", () => {
  for (const [name, scene, width] of lists)
    test(name, async () => {
      await withPage(
        { ...scene, initial: 50, total: 2000 },
        async (page) => {
          const wide = scene.mode === "table" && width !== 390;
          await page.evaluate(() => window.__virtual.replace(2000));
          await settled(page);
          // away from the start, and past what only the first rows cost
          await overSteps(page, wide);
          await settled(page);
          const { styled, came, stayed } = await overSteps(page, wide);
          const again = (styled - came) / stayed;
          console.info(
            `list restyle: ${name}: ${styled} elements styled, ${came} came, ${stayed} rows stayed, ${again.toFixed(2)} for each`,
          );
          expect(came).toBeGreaterThan(steps * rows);
          expect(stayed).toBeGreaterThan(steps * 10);
          expect(again).toBeLessThan(1.5);
        },
        width,
      );
    });
});
