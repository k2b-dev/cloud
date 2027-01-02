import type { Root } from "postcss";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";

// Chromium keeps one collection for a whole sheet: the last part of every rule that asks with `:has()` before its last
// part. When a row comes or goes, each element above it that asks such a question restyles everything in it that the
// collection names. A list or a row that asks is above or beside every row, so one row then restyles the whole list (#7758).

/** What holds rows, and the row itself. */
const HOLDS_ROWS = /^k2-(list|sec|sec-body|group|group-body|digest|nav-list|table-phone|dialog-body|row)$/;
/** A row or one of its own parts. */
const IN_ROW = /^k2-row(-(lead|l0|l1|l2|l3|title|time|end|marks|badge|open))?$/;
/** Each stands alone with its one row and asks only the one beside it: the slots of a long list, the entries of a calendar. */
const HOLDS_ONE = /^k2-(virtual-item|event)$/;
/** A list has one of these, so nothing in the rows follows the answer. */
const OUTSIDE_ROWS = /^k2-sec-link$/;

const compoundOf = (node: Node): Node[] => {
  const nodes = (node.parent as Selector).nodes;
  const at = nodes.indexOf(node as never);
  const end = nodes.findIndex((each, index) => index > at && each.type === "combinator");
  return nodes.slice(nodes.findLastIndex((each, index) => index < at && each.type === "combinator") + 1, end < 0 ? undefined : end);
};
const lastCompound = (selector: Selector): Node[] => (selector.nodes.length ? compoundOf(selector.nodes.at(-1)!) : []);

/** The classes of an element: its own, and in `:is()` or `:where()` those of the last part of each choice. */
const classesOf = (compound: readonly Node[]): string[] =>
  compound.flatMap((node) => {
    if (node.type === "class") return [node.value];
    if (node.type !== "pseudo" || (node.value !== ":is" && node.value !== ":where")) return [];
    return node.nodes.flatMap((choice) => classesOf(lastCompound(choice)));
  });

/** The element a `:has()` stands on: its classes, and whether another part of the selector follows it. */
const askingElement = (has: Node): { classes: string[]; followed: boolean } | undefined => {
  const classes: string[] = [];
  let followed = false;
  for (let node = has; ; ) {
    const own = compoundOf(node);
    const selector = node.parent as Selector;
    // an element that only stands beside or above in `:not(.a:has(…) > .b)` is not the one around the list
    if (!followed) classes.push(...classesOf(own));
    if (own.at(-1) !== selector.nodes.at(-1)) followed = true;
    const around = selector.parent as Node | undefined;
    if (around?.type !== "pseudo") return { classes, followed };
    if (around.value === ":has") return undefined;
    node = around;
  }
};

/** Every selector with which one row that comes or goes restyles the other rows of its list, and what to write instead. */
export const rowQuestions = (root: Root): string[] => {
  const found: string[] = [];
  root.walkRules((rule) => {
    if (!rule.selector.includes(":has(")) return;
    for (const selector of selectorParser().astSync(rule.selector).nodes) {
      const last = classesOf(lastCompound(selector));
      if (last.length > 0 && last.every((name) => OUTSIDE_ROWS.test(name))) continue;
      let asked = false;
      selector.walkPseudos((pseudo) => {
        if (pseudo.value !== ":has") return;
        const asking = askingElement(pseudo);
        if (!asking?.followed) return;
        const { classes } = asking;
        if (classes.some((name) => HOLDS_ROWS.test(name))) asked = true;
        // every pane has a scroller, so this question stands above every list: the scroller asks for itself
        if (classes.includes("k2-pane") && last.includes("k2-scroll") && /> \.k2-scroll/.test(String(pseudo))) asked = true;
        if (last.some((name) => IN_ROW.test(name)) && !classes.some((name) => HOLDS_ONE.test(name))) asked = true;
      });
      if (asked)
        found.push(
          `line ${rule.source?.start?.line}: ${String(selector).trim().replace(/\s+/g, " ")} → end the selector with the :has(), set a custom property there, and let the row or its part read it with var() (as --k2-list-box and --k2-press-l1 in v2.css)`,
        );
    }
  });
  return found;
};
