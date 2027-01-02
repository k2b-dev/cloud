import type postcss from "postcss";
import selectorParser from "postcss-selector-parser";

/** How heavy the cascade counts a selector: 1,000,000 for an id, 1,000 for a class, an attribute or a state, 1 for a tag. */
const weightOf = (selector: selectorParser.Selector): number => {
  const heaviest = (selectors: readonly selectorParser.Selector[]) => Math.max(0, ...selectors.map(weightOf));
  return selector.nodes.reduce((sum, node) => {
    if (node.type === "id") return sum + 1_000_000;
    if (node.type === "class" || node.type === "attribute") return sum + 1_000;
    if (node.type === "tag") return sum + 1;
    if (node.type !== "pseudo") return sum;
    const name = node.value.toLowerCase();
    if (name === ":where") return sum;
    if (name === ":is" || name === ":not" || name === ":has") return sum + heaviest(node.nodes);
    if (/^::|^:(?:before|after|first-line|first-letter)$/.test(name)) return sum + 1;
    // `:nth-child(2 of .a)` also counts its list
    const counted = name.startsWith(":nth-") ? /\sof\s([\s\S]+)\)$/.exec(String(node).trim())?.[1] : undefined;
    return sum + 1_000 + (counted ? heaviest(selectorParser().astSync(counted).nodes) : 0);
  }, 0);
};

/** The selectors of a sheet whose last part begins with an `:is()` of classes that weigh the same, each with the way to write it. */
export const listedClasses = (sheet: postcss.Root): string[] => {
  const found: string[] = [];
  sheet.walkRules((rule) => {
    if (!/:is\(/i.test(rule.selector)) return;
    for (const selector of selectorParser().astSync(rule.selector).nodes) {
      const at = selector.nodes.findLastIndex((node) => node.type === "combinator") + 1;
      const list = selector.nodes[at];
      if (list?.type !== "pseudo" || list.value.toLowerCase() !== ":is" || list.nodes.length < 2) continue;
      if (!list.nodes.every((option) => option.nodes[0]?.type === "class" && !option.some((node) => node.type === "combinator"))) continue;
      if (new Set(list.nodes.map(weightOf)).size > 1) continue;
      const [before, behind] = [selector.nodes.slice(0, at), selector.nodes.slice(at + 1)].map((nodes) => nodes.map(String).join(""));
      const written = list.nodes.map((option) => `${before}${String(option).trim()}${behind}`.trim());
      found.push(`line ${rule.source?.start?.line}: ${selector.toString().trim()} → write ${written.join(", ")}`);
    }
  });
  return found;
};
