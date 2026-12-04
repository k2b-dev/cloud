import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import postcss, { type Rule } from "postcss";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";

// Bun's CSS lowering writes every `:is()` rule three times: as `:-webkit-any()`, `:-moz-any()` and `:is()`. Cloud's
// browser floor is Tailwind v4's (Safari 16.4, Chrome 111, Firefox 128), and every one of them supports `:is()`, so the
// vendor copies only cost the engines selector matching: WebKit and Blink evaluate `:-webkit-any()` beside `:is()`.

type Specificity = readonly [number, number, number];
const NONE: Specificity = [0, 0, 0];
const PSEUDO_CLASS: Specificity = [0, 1, 0];
const add = (a: Specificity, b: Specificity): Specificity => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const compare = (a: Specificity, b: Specificity) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const max = (list: Specificity[]): Specificity => list.reduce((high, value) => (compare(value, high) > 0 ? value : high), NONE);

const VENDOR_ANY = /:-(?:webkit|moz)-any\(/i;
const LEGACY_PSEUDO_ELEMENTS = new Set([":before", ":after", ":first-line", ":first-letter"]);
const SELECTOR_LIST_PSEUDOS = new Set([":is", ":matches", ":not", ":has", ":-webkit-any", ":-moz-any"]);

/** The specificity of the `:is()` form, where a vendor `any()` counts like `:is()`. It errs low, never high: a
 * pseudo-class or pseudo-element with other arguments (`:nth-child(… of S)`, `::slotted()`) counts without them. */
const specificity = (selector: Selector): Specificity =>
  selector.nodes.reduce<Specificity>((total, node) => {
    if (node.type === "id") return add(total, [1, 0, 0]);
    if (node.type === "class" || node.type === "attribute") return add(total, PSEUDO_CLASS);
    if (node.type === "tag") return add(total, [0, 0, 1]);
    if (node.type !== "pseudo") return total;
    const name = node.value.toLowerCase();
    if (name.startsWith("::") || LEGACY_PSEUDO_ELEMENTS.has(name)) return add(total, [0, 0, 1]);
    if (name === ":where") return total;
    if (SELECTOR_LIST_PSEUDOS.has(name)) return add(total, max(node.nodes.map(specificity)));
    return add(total, PSEUDO_CLASS);
  }, NONE);

/** WebKit, Blink and Gecko count a vendor `any()` as one pseudo-class, `:is()` as its most specific argument. The
 * `:is()` copy is at least as specific as the vendor copy when every outermost vendor `any()` has an argument as
 * specific as a class. `:is(h2, h3)` does not: its vendor copy wins where a class rule competes, so it stays. */
const isCopyRedundant = (selector: string): boolean => {
  let redundant = true;
  const visit = (node: Node): void => {
    if (selectorParser.isPseudo(node) && /^:-(?:webkit|moz)-any$/i.test(node.value)) {
      if (compare(max(node.nodes.map(specificity)), PSEUDO_CLASS) < 0) redundant = false;
    } else if (selectorParser.isContainer(node)) node.each(visit);
  };
  selectorParser().astSync(selector).each(visit);
  return redundant;
};

const key = (selector: string, rule: Rule) => `${selector}{${rule.nodes.map(String).join(";")}}`;

/** Drop each vendor copy of an `:is()` rule whose `:is()` copy comes later in the same block, with the same
 * declarations and at least the same specificity: that copy wins every element the vendor copy matches, so the vendor
 * copy never applies. Every other rule stays as written. */
export const dropVendorAnyCopies = (css: string): string => {
  if (!VENDOR_ANY.test(css)) return css;
  const root = postcss.parse(css);
  // Bun writes the copies in order, `:-webkit-any()`, `:-moz-any()`, `:is()`; a rebundled sheet interleaves those of
  // neighbouring rules, so the `:is()` copy is not always the next rule.
  const lastIndex = new Map<Rule["parent"], Map<string, number>>();
  root.walkRules((rule) => {
    const inParent = lastIndex.get(rule.parent) ?? new Map<string, number>();
    lastIndex.set(rule.parent, inParent);
    inParent.set(key(rule.selector, rule), rule.parent?.index(rule) ?? -1);
  });
  const redundant: Rule[] = [];
  root.walkRules((rule) => {
    if (!VENDOR_ANY.test(rule.selector)) return;
    const twin = lastIndex.get(rule.parent)?.get(key(rule.selector.replace(/:-(?:webkit|moz)-any\(/gi, ":is("), rule));
    if (twin !== undefined && twin > (rule.parent?.index(rule) ?? -1) && isCopyRedundant(rule.selector)) redundant.push(rule);
  });
  for (const rule of redundant) rule.remove();
  return root.toString();
};

/** Apply {@link dropVendorAnyCopies} to one stylesheet file. */
export const dropVendorAnyCopiesInFile = async (path: string): Promise<void> => {
  const css = await readFile(path, "utf8");
  const dropped = dropVendorAnyCopies(css);
  if (dropped !== css) await writeFile(path, dropped);
};

/** Apply {@link dropVendorAnyCopies} to every stylesheet below `directory`. */
export const dropVendorAnyCopiesIn = async (directory: string): Promise<void> => {
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true }))
    if (entry.isFile() && entry.name.endsWith(".css")) await dropVendorAnyCopiesInFile(join(entry.parentPath, entry.name));
};
