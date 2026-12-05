import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import postcss, { type Rule } from "postcss";
import selectorParser, { type Node, type Pseudo, type Selector } from "postcss-selector-parser";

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
const isVendorAny = (node: Node): node is Pseudo => selectorParser.isPseudo(node) && /^:-(?:webkit|moz)-any$/i.test(node.value);
const isSelectorList = (node: Node): node is Pseudo =>
  selectorParser.isPseudo(node) && /^:(?:is|where|-webkit-any|-moz-any)$/i.test(node.value);
// Pseudo-classes without arguments that Safari 16.4, Chrome 111 and Firefox 128 all read, checked against MDN's browser
// compatibility data.
const SIMPLE_PSEUDO_CLASSES =
  "hover focus focus-visible focus-within active visited link disabled enabled checked indeterminate required optional invalid valid placeholder-shown read-only read-write first-child last-child only-child first-of-type last-of-type only-of-type empty root target";

const isNot = (node: Node): node is Pseudo => selectorParser.isPseudo(node) && /^:not$/i.test(node.value);

// The written form a vendor copy may go for, read on the selector's text and not on the parser's tree, so nothing the
// parser keeps silently (an escape, a comment, a modifier) passes: a list of compound selectors, each an optional type
// or `*` and then classes, IDs, attributes, the pseudo-classes above, `:lang()` of one language code, and `:is()`,
// `:where()` or `:not()` of such a list. Identifiers are ASCII as CSS Syntax 3 reads them (`1a` or `-1` is none);
// `--` alone, an identifier only since a later change to CSS Syntax, is left out too. Whitespace stands only around a
// comma, and only what CSS counts as whitespace: space, tab, line feed, carriage return and form feed, not a vertical
// tab, a no-break space or another Unicode space. Blink reads only compound selectors inside `:-webkit-any()`, and a
// browser drops an argument of the forgiving `:is()` it cannot read, so anything else keeps the vendor copy.
const IDENT = "(?:--[a-zA-Z0-9_-]|-?[a-zA-Z_])[a-zA-Z0-9_-]*";
const HEAD = /^(?:-?[a-zA-Z_][a-zA-Z0-9_-]*|\*)/;
const PART = new RegExp(
  [
    `\\.${IDENT}`,
    `#${IDENT}`,
    // a string as CSS tokenizes one: no backslash, and no line feed, carriage return or form feed, which make it a
    // bad string the browser drops
    `\\[${IDENT}(?:[~|^$*]?=(?:${IDENT}|"[^"\\\\\\n\\r\\f]*"|'[^'\\\\\\n\\r\\f]*')(?: i)?)?\\]`,
    `:(?:${SIMPLE_PSEUDO_CLASSES.split(" ").join("|")})(?![a-zA-Z0-9_(-])`,
    ":lang\\([a-zA-Z]{2,3}\\)",
  ]
    .map((part) => `^${part}`)
    .join("|"),
);
const LIST_PSEUDO = /^:(?:is|where|not)\(/;
const COMMA = /^[ \t\n\r\f]*,[ \t\n\r\f]*/;

/** The end of the compound selector that starts at `start`, or -1 where none does. */
const compoundEnd = (text: string, start: number): number => {
  let at = start;
  const head = HEAD.exec(text.slice(at));
  if (head) at += head[0].length;
  let parts = 0;
  for (;;) {
    const rest = text.slice(at);
    const part = PART.exec(rest);
    const list = part ? undefined : LIST_PSEUDO.exec(rest);
    if (part) at += part[0].length;
    else if (list) {
      const end = listEnd(text, at + list[0].length);
      if (end < 0 || text[end] !== ")") return -1;
      at = end + 1;
    } else break;
    parts += 1;
  }
  return head || parts > 0 ? at : -1;
};

/** The end of the list of compound selectors that starts at `start`, or -1 where none does. */
const listEnd = (text: string, start: number): number => {
  let at = compoundEnd(text, start);
  while (at >= 0) {
    const comma = COMMA.exec(text.slice(at));
    if (!comma) return at;
    at = compoundEnd(text, at + comma[0].length);
  }
  return -1;
};

/** Whether the arguments of an `:is()` are written as a list that every supported browser reads in full. */
const plainList = (text: string): boolean => listEnd(text, 0) === text.length;

/** The specificity of a {@link plainList} selector in its `:is()` form, where a vendor `any()` counts like `:is()`. */
const specificity = (selector: Selector): Specificity =>
  selector.nodes.reduce<Specificity>((total, node) => {
    if (node.type === "id") return add(total, [1, 0, 0]);
    if (node.type === "class" || node.type === "attribute") return add(total, PSEUDO_CLASS);
    if (node.type === "tag") return add(total, [0, 0, 1]);
    if (node.type !== "pseudo") return total;
    if (/^:where$/i.test(node.value)) return total;
    if (isSelectorList(node) || isNot(node)) return add(total, max(node.nodes.map(specificity)));
    return add(total, PSEUDO_CLASS);
  }, NONE);

/** The `:is()` copy of a vendor copy's selector, and whether removing the vendor copy is safe. Only real vendor
 * pseudo-classes are rewritten, never text in an attribute value or an escape; without one, or for a selector that
 * does not parse, there is no copy and the rule stays as written.
 * WebKit, Blink and Gecko count a vendor `any()` as one pseudo-class, `:is()` as its most specific argument. The
 * `:is()` copy is at least as specific as the vendor copy when every outermost vendor `any()` is a {@link plainList} with
 * an argument as specific as a class. `:is(h2, h3)` has none: its vendor copy wins where a class rule competes.
 * And the vendor copy may go only where no pseudo-class but `:not()` holds its vendor `any()`, at any depth. `:not()`
 * forgives nothing: a browser that cannot read the vendor function drops the whole rule, as at the top, so the vendor
 * copy matches at most what the `:is()` copy matches. A forgiving `:is()` or `:where()` (and `:has()`, forgiving in
 * older browsers) drops only that argument instead: under `:not()` that turns around, `.x:not(:where(:-moz-any(.a)))`
 * matches every `.x` in Chromium, also `.x.a`, which the `:is()` copy leaves out; and WebKit keeps `:-moz-any()` in a
 * forgiving list and matched some elements with it that the `:is()` copy did not (`css-vendor-any.browser.test.ts`). */
const isCopy = (selector: string): { twin: string; redundant: boolean } | undefined => {
  let root: ReturnType<ReturnType<typeof selectorParser>["astSync"]>;
  try {
    root = selectorParser().astSync(selector);
  } catch {
    return undefined;
  }
  let redundant = true;
  const outermost: Pseudo[] = [];
  const visit = (node: Node, nested: boolean): void => {
    const inside = nested || (selectorParser.isPseudo(node) && !isNot(node));
    if (isVendorAny(node)) {
      outermost.push(node);
      if (nested) redundant = false;
    } else if (selectorParser.isContainer(node)) node.each((child) => visit(child, inside));
  };
  root.each((node) => visit(node, false));
  if (outermost.length === 0) return undefined;
  // safety on the arguments as written, before the rewrite below turns a vendor function inside them into `:is()`: one
  // there keeps the copy, since a browser that cannot read it drops it from a forgiving list inside, as above
  for (const any of outermost) {
    const args = any.nodes.map(String).join(",");
    if (VENDOR_ANY.test(args) || !plainList(args) || compare(max(any.nodes.map(specificity)), PSEUDO_CLASS) < 0) redundant = false;
  }
  root.walkPseudos((pseudo) => {
    if (isVendorAny(pseudo)) pseudo.value = ":is";
  });
  return { twin: root.toString(), redundant };
};

/** Whether a vendor copy with this selector may go once its `:is()` copy follows (see {@link dropVendorAnyCopies}). */
export const vendorCopyMayGo = (selector: string): boolean => isCopy(selector)?.redundant === true;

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
    const copy = isCopy(rule.selector);
    if (!copy?.redundant) return;
    const twin = lastIndex.get(rule.parent)?.get(key(copy.twin, rule));
    if (twin !== undefined && twin > (rule.parent?.index(rule) ?? -1)) redundant.push(rule);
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
