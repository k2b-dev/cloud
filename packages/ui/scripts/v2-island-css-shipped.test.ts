import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";
import { PLACE_MARKS, shippedV2Css, transparentIslands } from "./v2-island-css";
import { v2Parts } from "./v2-parts";
import { selectorNodes } from "./v2-unkeyed-has";

const W = ":where(solid-island,solid-client)";
const none = new Set<string>();
const source = readFileSync(resolve(import.meta.dir, "../src/v2/v2.css"), "utf8");
const shipped = shippedV2Css(source);
/** The shipped sheet without the marks at its end, which the model does not have. */
const rules = shipped.replace(PLACE_MARKS, "");

test("in the shipped sheet, a place in a wrapper names the wrapper's tag and the element's class inside :has()", () => {
  expect(shippedV2Css(".a + .c{x:1}", none)).toContain(`${W}:has(>.a:where(solid-island>.a:last-child,solid-client>.a:last-child))+.c`);
  expect(shippedV2Css(".a:has(+ .b){x:1}", none)).toContain(`+${W}>.b:where(solid-island>.b:first-child,solid-client>.b:first-child)`);
  const around = ":where(:not(solid-island>*):not(solid-client>*),solid-island:first-child>*,solid-client:first-child>*)";
  expect(shippedV2Css(".a:has(> .b:first-child){x:1}", none)).toStartWith(
    `.a:has(>.b:first-child${around},>${W}>.b:first-child${around}){x:1}`,
  );
  // outside of `:has()` no new element asks for it
  expect(shippedV2Css(".a + .c{x:1}", none)).toContain(`.a+${W}>.c:where(:first-child)`);
});

/** The weight of a selector as one number: ids, classes and tags. */
const weight = (node: Node): number => {
  if (node.type === "id") return 1_000_000;
  if (node.type === "class" || node.type === "attribute") return 1000;
  if (node.type === "tag") return 1;
  if (node.type === "selector") return node.nodes.reduce((sum, part) => sum + weight(part), 0);
  if (node.type !== "pseudo" || node.value === ":where") return 0;
  if (node.value.startsWith("::")) return 1;
  const heaviest = Math.max(0, ...node.nodes.map(weight));
  return /^:(is|not|has)$/.test(node.value) ? heaviest : 1000 + (/ of /.test(String(node)) ? heaviest : 0);
};
const weights = (css: string): number[] =>
  selectorNodes(css).flatMap((node) => (node.type === "rule" ? selectorParser().astSync(node.selector).nodes.map(weight) : []));

test("every selector of the shipped sheet weighs what the model's weighs", () => {
  const expected = weights(transparentIslands(source, v2Parts()));
  expect(expected.length).toBeGreaterThan(4000);
  expect(weights(rules)).toEqual(expected);
}, 30_000);

// WebKit asks such a compound again for every element that any page inserts (#7048).
test("inside :has(), no place of the shipped sheet stands on a wrapper without its tag", () => {
  const found = new Set<string>();
  for (const node of selectorNodes(shipped))
    if (node.type === "rule")
      selectorParser((root) =>
        root.walkPseudos((has) => {
          if (has.value !== ":has") return;
          has.walkPseudos((place) => {
            if (!/^:(first|last|only|nth|nth-last)-child$/.test(place.value)) return;
            const siblings: Node[] = (place.parent as Selector).nodes;
            const before = siblings.slice(0, siblings.indexOf(place));
            const compound = before.slice(before.findLastIndex((each) => each.type === "combinator") + 1);
            if (compound.some((each) => String(each) === W)) found.add(String(place.parent));
          });
        }),
      ).processSync(node.selector);
  expect([...found]).toEqual([]);
}, 30_000);

test("the marks that keep WebKit up to date end the shipped sheet and stay when Bun minifies it", async () => {
  expect(shipped.trimEnd()).toEndWith(PLACE_MARKS);
  const folder = mkdtempSync(join(tmpdir(), "v2-place-marks-"));
  try {
    const entry = join(folder, "marks.css");
    writeFileSync(entry, PLACE_MARKS);
    const build = await Bun.build({ entrypoints: [entry], minify: true });
    expect((await build.outputs[0]!.text()).trim()).toBe(PLACE_MARKS);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
