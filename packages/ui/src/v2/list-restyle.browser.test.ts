import { describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { browserName, settled } from "../../test/browser";
import type { VirtualScene } from "../../test/v2-virtual.fixture";
import { scroller, withPage } from "../../test/virtual-list.browser-harness";

// A scroll step of a long list styles the rows that come and leaves the parts of the rows that stay alone (#7936). One
// rule can break that for every list of every application: Chromium joins the targets of all rules like `.a:has(…) > .b`
// in the sheet, and when a row comes or goes, it styles each `.b` in the list again. Nothing looks wrong then, and a step
// takes longer. So this counts the elements that the browser styles again. It says the same on every machine, and only
// Chromium tells it.

const steps = 10;
/** How many rows a step brings. */
const rows = 5;
/**
 * What is still styled again in each row that stays: the row itself, because rules about its place ask its neighbors and
 * its list, and a button, because rules for bars and heads end in it. Take a name out when that is over, add none.
 */
const known = ["k2-row", "k2-btn"];

declare global {
  interface Window {
    /** Everything that stood in the list while it scrolled, and whether it came then. It also keeps what left. */
    __listRestyle: Map<Element, boolean>;
  }
}

/**
 * Scrolls ten steps. Returns how many rows stayed, added up over the steps, and how often each part of a row was styled
 * again, for each row that stayed. An element that comes is styled once for that, which does not count.
 */
const overSteps = async (page: Page, wide: boolean) => {
  const cdp = await page.context().newCDPSession(page);
  const styled = new Map<number, number>();
  cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const { name, args } of value as { name?: string; args?: { data?: { nodeId?: number; pseudoId?: number } } }[]) {
      const data = args?.data;
      if (name === "StyleResolver::ResolveStyle" && data?.nodeId && !data.pseudoId)
        styled.set(data.nodeId, (styled.get(data.nodeId) ?? 0) + 1);
    }
  });
  await cdp.send("Tracing.start", {
    categories: "disabled-by-default-devtools.timeline.invalidationTracking",
    transferMode: "ReportEvents",
  });
  const stayed = await scroller(page, wide).evaluate(
    async (view, { steps, rows }) => {
      const seen = new Map([...view.querySelectorAll("*")].map((element) => [element, false]));
      window.__listRestyle = seen;
      const drawn = () => [...view.querySelectorAll<HTMLElement>("[data-virtual-index]")].filter((row) => row.getClientRects().length);
      const height = drawn()[0]!.getBoundingClientRect().height;
      const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      let stayed = 0;
      for (let step = 0; step < steps; step++) {
        const before = new Set(drawn());
        view.scrollTop += rows * height;
        await frame();
        for (const element of view.querySelectorAll("*")) if (!seen.has(element)) seen.set(element, true);
        stayed += drawn().filter((row) => before.has(row)).length;
      }
      return stayed;
    },
    { steps, rows },
  );
  const complete = new Promise((done) => cdp.once("Tracing.tracingComplete", done));
  await cdp.send("Tracing.end");
  await complete;
  const nodes = [...styled.keys()];
  const objects = await Promise.all(nodes.map((backendNodeId) => cdp.send("DOM.resolveNode", { backendNodeId })));
  const { result } = await cdp.send("Runtime.callFunctionOn", {
    objectId: objects[0]!.object.objectId!,
    functionDeclaration: `(...elements) => elements.map((element) => {
      const came = window.__listRestyle.get(element);
      return came !== undefined && element.closest("[data-virtual-index]")
        ? { part: element.classList[0] ?? element.localName, came }
        : null;
    })`,
    arguments: objects.map(({ object }) => ({ objectId: object.objectId })),
    returnByValue: true,
  });
  await cdp.detach();
  const again: Record<string, number> = {};
  (result.value as ({ part: string; came: boolean } | null)[]).forEach((element, index) => {
    if (!element) return;
    const times = styled.get(nodes[index]!)! - (element.came ? 1 : 0);
    again[element.part] = (again[element.part] ?? 0) + times / stayed;
  });
  return { stayed, again };
};

const lists: [name: string, scene: Omit<VirtualScene, "initial" | "total">, width: number][] = [
  ["a list", { mode: "list", lines: 2 }, 1440],
  ["a list on the phone", { mode: "list", lines: 2 }, 390],
  ["a table", { mode: "table" }, 1440],
  ["a table on the phone", { mode: "table" }, 390],
  ["a table of two lines on the phone", { mode: "table", lines: 2 }, 390],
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
          const { stayed, again } = await overSteps(page, wide);
          const counts = Object.entries(again).map(([part, times]) => `${part} ${times.toFixed(2)}`);
          console.info(`list restyle: ${name}: ${stayed} rows stayed, styled again for each of them: ${counts.join(", ")}`);
          expect(stayed).toBeGreaterThan(steps * 10);
          const parts = Object.keys(again).filter((part) => !known.includes(part) && again[part]! > 0.5);
          expect(parts).toEqual([]);
        },
        width,
      );
    });
});
