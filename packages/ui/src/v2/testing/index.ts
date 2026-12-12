/**
 * `@k2b/ui/v2/testing`: check a v2 screen in a Playwright test the same way @k2b/ui checks its own primitives.
 *
 * - `assertV2Layout(page)`: fails a browser test with every measured layout finding, including wrappers without a box.
 * - `checkV2Css(source)`: app stylesheet findings, without a browser or filesystem dependency.
 * - `measureV2Layout(page)`: edges, double lines, type roles and grips as numbers; `problems` is empty when the page
 *   keeps the v2 rules.
 * - `describeV2Page(page)`: the text outline of `describeV2` from a laid-out page, with hidden parts and dropped
 *   columns at the page's width.
 * - `settled(page)`: waits for fonts, layout and finite animations before anything is read.
 * - `visibleCount(locator)`, `visibleTexts(locator)`: count or read only what a person sees, not the parts a component
 *   keeps for another width or height.
 * - `readFloatingBars(page, parts?)`: every floating bar as painted (its look, its corner, the contrast of what stands
 *   on it), for the style contract of @k2b/ui's bars and of an app's own `k2-floatbar`.
 *
 * Needs Playwright in the consumer (an optional peer dependency); nothing here is part of the main export.
 */
import type { Page } from "playwright";
import { describeV2 } from "../describe";
import { measureV2Layout, type V2LayoutOptions } from "./measure-v2-layout";
import { measureV2Wrappers } from "./wrappers";

export { checkV2Css, type V2CssFinding } from "./check-css";
export { type FloatingBarParts, type FloatingBarReading, readFloatingBars } from "./floating-bars";
export { measureV2Layout, type V2GripMeasure, type V2Layout, type V2LayoutOptions } from "./measure-v2-layout";
export { settled } from "./settled";
export { visibleCount, visibleTexts } from "./visible";

/** The `describeV2` outline of a laid-out page, from `root` (the whole body by default). */
export const describeV2Page = async (page: Page, root = "body"): Promise<string> => {
  const outline = (await page.evaluate(
    `(() => { const root = document.querySelector(${JSON.stringify(root)}); return root ? (${describeV2})(root, { layout: true }) : null; })()`,
  )) as string | null;
  if (outline === null) throw new Error(`describeV2Page: no element matches ${root}`);
  const wrappers = await measureV2Wrappers(page, root, "[data-k2-canvas]");
  if (!wrappers.length) return outline;
  const problems = outline.match(/Problems \((\d+)\):/);
  const combined = problems
    ? outline.replace(problems[0], `Problems (${Number(problems[1]) + wrappers.length}):`)
    : `${outline}\n\nProblems (${wrappers.length}):`;
  return `${combined}\n${wrappers.map((problem) => `- ${problem}`).join("\n")}`;
};

/** Assert the measured layout rules, including wrappers without a box. Throws with every finding and its fix. */
export const assertV2Layout = async (page: Page, options: V2LayoutOptions = {}): Promise<void> => {
  const { problems } = await measureV2Layout(page, options);
  if (problems.length) throw new Error(`V2 layout problems (${problems.length}):\n- ${problems.join("\n- ")}`);
};
