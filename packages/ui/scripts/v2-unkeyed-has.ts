import postcss from "postcss";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";

// WebKit files a `:has()` argument under a class, id, attribute or tag of its subject, the last compound of the
// argument. An argument whose subject names none of them (`> *`, `> :not(.a)`, `> :is(.a, .b)`, `:focus-visible`) it
// asks again for every element any page inserts or removes, and the anchors it reaches restyle. In the shipped v2.css
// (every relation also through an island wrapper) such arguments cost half of WebKit's style time when a page inserts
// 300 nodes; arguments keyed only by an attribute or a tag cost little there (#4860, #5652). The repository rule
// `v2-unkeyed-has` (scripts/checks) holds the shipped sheet's count of them.

/** An argument of `:has()` whose last compound names no class, id, attribute or tag outside parentheses. */
export const unkeyed = (argument: Selector): boolean => {
  const nodes = argument.nodes;
  let start = nodes.length;
  while (start > 0 && nodes[start - 1]!.type !== "combinator") start--;
  return !nodes
    .slice(start)
    .some((node) => node.type === "class" || node.type === "id" || node.type === "attribute" || node.type === "tag");
};

/** The style rules of a sheet in order, without the steps of keyframes. */
export const styleRules = (css: string): postcss.Rule[] => {
  const rules: postcss.Rule[] = [];
  postcss.parse(css).walkRules((rule) => {
    if (!(rule.parent?.type === "atrule" && /keyframes$/.test((rule.parent as postcss.AtRule).name))) rules.push(rule);
  });
  return rules;
};

export type UnkeyedHas = { line: number; key: string; selector: string };

/**
 * Every unkeyed `:has()` argument of a sheet, keyed by the argument's text with whitespace collapsed. `lines`: the
 * source line of each rule in order, for a sheet built from a source that keeps every rule in its place.
 */
export const unkeyedHas = (css: string, lines?: readonly number[]): UnkeyedHas[] => {
  const found: UnkeyedHas[] = [];
  styleRules(css).forEach((rule, index) => {
    selectorParser((root) => {
      for (const selector of root.nodes)
        selector.walk((node: Node) => {
          if (node.type !== "pseudo" || node.value.toLowerCase() !== ":has") return;
          for (const argument of node.nodes as Selector[])
            if (unkeyed(argument))
              found.push({
                line: lines?.[index] ?? rule.source?.start?.line ?? 0,
                key: String(argument).trim().replace(/\s+/g, " "),
                selector: String(selector).trim(),
              });
        });
    }).processSync(rule.selector);
  });
  return found;
};
