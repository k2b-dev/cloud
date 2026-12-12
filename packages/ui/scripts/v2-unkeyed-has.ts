import postcss from "postcss";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";
import { scopeLists, skipQuoted } from "./v2-island-css";

// WebKit files a `:has()` argument under a class, id, attribute or tag of its subject, the last compound of the
// argument. An argument whose subject names none of them (`> *`, `> :not(.a)`, `> :is(.a, .b)`, `:focus-visible`) it
// asks again for every element any page inserts or removes, and the anchors it reaches restyle. In the shipped v2.css
// (every relation also through an island wrapper) such arguments cost half of WebKit's style time when a page inserts
// 300 nodes; arguments keyed only by an attribute or a tag cost little there (#4860, #5652). The repository rule
// `v2-unkeyed-has` (scripts/checks) holds the shipped sheet's count of them.
//
// A keyed argument that looks at a following sibling and asks a place (`+ .k2-seam:not(:last-child)`,
// `+ .x > .y:nth-child(1 of .z)`) WebKit asks again whenever any element of the page gets children, even inside an
// `@media` that does not apply: five such rules of a phone layout cost a third of the shipped sheet's style time on a
// desktop page (#5652). The rule holds the written sheet's count of them too; the island transform's own
// `:where(:first-child)` copies do not count. Ask the anchor's own place instead (`:not(:nth-last-child(1 of .x))`).

const PLACE = /^:(first|last|only|nth|nth-last)-(child|of-type)$/i;

/** An argument of `:has()` that starts at a sibling (`+`, `~`) and asks a place anywhere inside it. */
export const placedSibling = (argument: Selector): boolean => {
  const first = argument.nodes[0];
  if (first?.type !== "combinator" || !/[+~]/.test(first.value)) return false;
  let asks = false;
  argument.walk((node: Node) => {
    if (node.type === "pseudo" && PLACE.test(node.value)) asks = true;
  });
  return asks;
};

/** An argument of `:has()` whose last compound names no class, id, attribute or tag outside parentheses. */
export const unkeyed = (argument: Selector): boolean => {
  const nodes = argument.nodes;
  let start = nodes.length;
  while (start > 0 && nodes[start - 1]!.type !== "combinator") start--;
  return !nodes
    .slice(start)
    .some((node) => node.type === "class" || node.type === "id" || node.type === "attribute" || node.type === "tag");
};

/** An at-rule as written: postcss ends the keyword at a backslash, `@sco\pe` is `sco` with the prelude `\pe …`. */
const atRuleText = (node: postcss.AtRule): string => `@${node.name}${node.raws.afterName ?? " "}${node.params}`;

/**
 * The nodes of a sheet that hold selectors, in order: style rules (not the steps of keyframes), `@scope` preludes, and
 * at-rules with an escape in their keyword or prelude, which could be either.
 */
export const selectorNodes = (css: string): (postcss.Rule | postcss.AtRule)[] => {
  const nodes: (postcss.Rule | postcss.AtRule)[] = [];
  postcss.parse(css).walk((node) => {
    if (node.type === "atrule" && (node.name.toLowerCase() === "scope" || escapes(atRuleText(node)))) nodes.push(node);
    if (node.type === "rule" && !(node.parent?.type === "atrule" && /keyframes$/i.test((node.parent as postcss.AtRule).name)))
      nodes.push(node);
  });
  return nodes;
};

/** An argument's text with every run of whitespace between its parts made one space; strings and escapes stay. */
const keyOf = (argument: Selector): string => {
  const copy = argument.clone({});
  const collapse = (text: string) => text.replace(/\s+/g, " ");
  copy.walk((node: Node) => {
    node.spaces.before = collapse(node.spaces.before);
    node.spaces.after = collapse(node.spaces.after);
    if (node.type === "combinator") node.value = collapse(node.value);
  });
  return String(copy).trim();
};

/** Whether `text` holds a backslash outside its quoted strings and comments. */
const escapes = (text: string): boolean => {
  for (let index = 0; index < text.length; index = skipQuoted(text, index) + 1) if (text[index] === "\\") return true;
  return false;
};

/** An unkeyed argument (`key`), or a selector, prelude or at-rule keyword with an escape (`escaped`). */
export type UnkeyedHas = { line: number; key: string; selector: string; escaped?: boolean };

/**
 * Every unkeyed `:has()` argument of a sheet, in style rules and `@scope` preludes, keyed by the argument's text with
 * whitespace collapsed. `lines`: the source line of each node of `selectorNodes` in order, for a sheet built from a
 * source that keeps every rule in its place. A backslash outside a quoted string in a selector, an `@scope` prelude or
 * an at-rule's keyword comes back as `escaped`: `:\68 as()` is `:has()` and `@sco\70 e` is `@scope`, and rather than
 * decode every escape, the rule refuses them, as the island transform does. `asks`: which arguments count, `unkeyed` by
 * default.
 */
export const unkeyedHas = (css: string, lines?: readonly number[], asks: (argument: Selector) => boolean = unkeyed): UnkeyedHas[] => {
  const found: UnkeyedHas[] = [];
  selectorNodes(css).forEach((node, index) => {
    const line = lines?.[index] ?? node.source?.start?.line ?? 0;
    const text = node.type === "rule" ? node.selector : atRuleText(node);
    if (escapes(text)) {
      found.push({ line, key: "", selector: text.trim(), escaped: true });
      return;
    }
    const { roots, limits } = node.type === "rule" ? { roots: node.selector, limits: undefined } : scopeLists(node.params);
    for (const list of [roots, limits])
      if (list !== undefined)
        selectorParser((root) => {
          for (const selector of root.nodes)
            selector.walk((pseudo: Node) => {
              if (pseudo.type !== "pseudo" || pseudo.value.toLowerCase() !== ":has") return;
              for (const argument of pseudo.nodes as Selector[])
                if (asks(argument)) found.push({ line, key: keyOf(argument), selector: String(selector).trim() });
            });
        }).processSync(list);
  });
  return found;
};
