import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";
import { shippedV2Css, transparentIslands } from "./v2-island-css";
import { v2Parts } from "./v2-parts";
import { selectorNodes } from "./v2-unkeyed-has";

const W = ":where(solid-island,solid-client)";
const LAST = ":where(solid-island>:last-child,solid-client>:last-child)";
const FIRST = ":where(solid-island>:first-child,solid-client>:first-child)";
const none = new Set<string>();
const source = readFileSync(resolve(import.meta.dir, "../src/v2/v2.css"), "utf8");
const shipped = shippedV2Css(source);

test("in the shipped sheet, a place in a wrapper names the wrapper's tag inside :has()", () => {
  expect(shippedV2Css(".a + .c{x:1}", none)).toContain(`${W}:has(>.a${LAST})+.c`);
  expect(shippedV2Css(".a:has(+ .b){x:1}", none)).toContain(`+${W}>.b${FIRST}`);
  const around = ":where(:not(solid-island>*):not(solid-client>*),solid-island:first-child>*,solid-client:first-child>*)";
  expect(shippedV2Css(".a:has(> .b:first-child){x:1}", none)).toBe(`.a:has(>.b:first-child${around},>${W}>.b:first-child${around}){x:1}`);
  // outside of `:has()` no new element asks for it
  expect(shippedV2Css(".a + .c{x:1}", none)).toContain(`.a+${W}>.c:where(:first-child)`);
});

test("without the tags the shipped sheet is the model's, letter for letter", () => {
  const places = /:where\(:not\(solid-island>\*\):not\(solid-client>\*\),solid-island(.*?)>\*,solid-client\1>\*\)/g;
  const untagged = shipped
    .replaceAll(places, (_, place: string) => `:where(:not(${W}>*),${W}${place}>*)`)
    .replaceAll(LAST, ":where(:last-child)")
    .replaceAll(FIRST, ":where(:first-child)");
  expect(untagged).toBe(transparentIslands(source, v2Parts()));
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
