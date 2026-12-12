import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import selectorParser, { type Node } from "postcss-selector-parser";
import { browserName, launchBrowser, launchHookMs } from "../../ui/test/browser";
import { dropVendorAnyCopies } from "./css-vendor-any";

// The browser as the judge of `dropVendorAnyCopies`, twice. First: a vendor copy may go only where the `:is()` copy
// keeps every argument, so each argument it drops for (and each argument of a nested `:is()`, `:where()` or `:not()`)
// must be a selector the engine reads. Second: removing the vendor copies changes no element's colour, on a page of a
// few hundred elements with the corpus's names. A fixed seed makes the corpus and the page the same on every run:
// valid and broken selectors mixed (digits and dashes first, `*` and types out of place, escapes, whitespace,
// namespaces, modifiers, combinators, nesting), each in a rule that may hold its vendor function under `:where()`,
// `:is()` or `:not()`, and the cases of earlier reviews.

const REVIEWED = [
  ":is(th,#ignored::before),td",
  ":is(th,#ignored:nth-child(bogus)),td",
  ":is(th,:has(#a)),td",
  ":not(:is(.a .b)),.c",
  "[data-x=y s],.b",
  '[x="y"s],.b',
  "[x=y \\73],.b",
  "[x=y s/**/],.b",
  '[x="a\\"b"],.b',
  "[x=y  i],.b",
  ":is(th,#a[x=-1]),td",
  ":is(th,#1a),td",
  ".-1,.b",
  "#a*,.b",
  "ns|a,.b",
  ":open,.b",
  ":dir(ltr),.b",
  ":is(th,#a\u000b),td",
  "th,#a\u000b,td",
  ':is(th,#a[x="\n]"]\n,td),td',
];
/** A rule's selector around its vendor function (`%`). */
type Item = { wrap: string; args: string };
const REVIEWED_ITEMS: Item[] = [
  ...REVIEWED.map((args) => ({ wrap: ".x%", args })),
  // Chromium drops `:-moz-any(.a)` from the forgiving `:where()`, so the `:not()` matches every `.x`, also `.x.a`
  { wrap: ".x:not(:where(%))", args: ".a" },
  { wrap: ".x:not(:is(%))", args: ".a" },
  // the same one level down: a vendor function inside the arguments
  { wrap: ".x%", args: ".b,:not(:where(:-moz-any(.a)))" },
];

/** A small deterministic generator (mulberry32). */
const generator = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const next = generator(5621);
const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
const chance = (p: number) => next() < p;
// half the corpus is sound: it picks from the first, valid entries of each list and only now and then from the rest
let sound = false;
const from = <T>(list: readonly T[], valid: number): T => (sound && !chance(0.03) ? pick(list.slice(0, valid)) : pick(list));

const IDENTS = ["a", "b-c", "_x", "--v", "-w", "x1", "A", "1a", "-1", "-", "--", "a\\62", "\\31 a", "é", "a/**/b"];
const HEADS = ["th", "td", "div", "-x", "*", "TH", "--x", "ns|a", "*|a", "|a", "*|*", "1a", "a\\62"];
const VALUES = [
  ...IDENTS.slice(0, 7),
  '"v"',
  "'v'",
  '""',
  '"a b"',
  ...IDENTS.slice(7),
  '"a\nb"',
  "'a\rb'",
  '"a\r\nb"',
  "'a\fb'",
  '"a\\"b"',
  "'a\\'b'",
  "1",
  "-1",
  "0.5",
];
const OPERATORS = ["", "=", "~=", "|=", "^=", "$=", "*=", "!=", "=="];
const MODIFIERS = ["", "", "", " i", " I", " s", "s", "  i", " i/**/", "i", " \\69"];
const PSEUDOS = [
  ":hover",
  ":focus-visible",
  ":focus-within",
  ":first-child",
  ":checked",
  ":placeholder-shown",
  ":read-only",
  ":lang(ar)",
  ":open",
  ":popover-open",
  ":dir(ltr)",
  ":nth-child(2)",
  ":nth-child(bogus)",
  ":has(.a)",
  ":has(> .a)",
  ":hover(.a)",
  ":lang(zh-Hant)",
  ':lang("ar")',
  ":lang(ar,he)",
  ":lang(a)",
  "::before",
  ":before",
  ":-moz-focusring",
  ":matches(.a)",
  ":focus-visible-x",
  ":HOVER",
  ":",
  ":is()",
  ":not()",
];
const COMBINATORS = [" ", ">", " > ", "+", "~", "||", " /**/ "];
const COMMAS = [
  ",",
  ", ",
  " ,",
  " , ",
  ",\t",
  ",\n",
  "\r\n,\f",
  ",\u000b",
  "\u000b,",
  ",\u00a0",
  "\u00a0,",
  "\ufeff,",
  ",\u2003",
  "\u3000,",
];
// whitespace at an argument's edge: CSS whitespace first, then characters CSS does not count as whitespace
const EDGES = [" ", "\t", "\n", "\u000b", "\u00a0", "\ufeff", "\u2003", "\u3000"];

const attribute = (): string => {
  const operator = from(OPERATORS, 7);
  const name = !sound && chance(0.08) ? pick(["ns|a", "*|a", "|a"]) : from(IDENTS, 7);
  return operator ? `[${name}${operator}${from(VALUES, 11)}${from(MODIFIERS, 4)}]` : `[${name}]`;
};
const part = (depth: number): string => {
  const kind = next();
  if (kind < 0.25) return `.${from(IDENTS, 7)}`;
  if (kind < 0.4) return `#${from(IDENTS, 7)}`;
  if (kind < 0.6) return attribute();
  if (kind < 0.85 || depth > 1) return from(PSEUDOS, 8);
  // also a vendor function inside the arguments, as a rebundled sheet may hold one
  const name = chance(0.12) ? pick(["-webkit-any", "-moz-any"]) : from(["is", "where", "not", "IS"], 3);
  return `:${name}(${list(depth + 1)})`;
};
const compound = (depth: number): string => {
  const head = chance(0.4) ? from(HEADS, 6) : "";
  const parts = Array.from({ length: Math.floor(next() * 3) + (head ? 0 : 1) }, () => part(depth)).join("");
  // out of place: a type or `*` after a part or after a type (`a*`)
  const odd = chance(sound ? 0.01 : 0.06);
  const written = odd ? (chance(0.5) ? `${parts}${pick(HEADS)}` : `${pick(HEADS)}${pick(HEADS)}${parts}`) : `${head}${parts}`;
  return chance(sound ? 0.02 : 0.08) ? `${written}${pick(COMBINATORS)}${pick(HEADS)}${part(depth)}` : written;
};
const list = (depth: number): string => {
  const items = Array.from({ length: Math.floor(next() * 3) + 1 }, () => compound(depth));
  let text = items.map((item, index) => (index === 0 ? item : `${from(COMMAS, 7)}${item}`)).join("");
  if (chance(sound ? 0.005 : 0.03)) text = `${pick(EDGES)}${text}`;
  if (chance(sound ? 0.005 : 0.03)) text = `${text}${pick(EDGES)}`;
  return text;
};
const WRAPS = [
  ".x%",
  "% .x",
  ".x:where(%)",
  ".x:is(%)",
  ".x:has(%)",
  ".x:not(%)",
  ".x:not(.y, %)",
  ".x:not(%) .z",
  ".x:not(:where(%))",
  ".x:not(:is(%))",
  ".x:not(.y, :where(%) .z)",
  ":not(:has(%)) .x",
  ".x:not(% .z)",
  ".x:not(.y %)",
];
const item = (): Item => ({ wrap: chance(0.5) ? ".x%" : pick(WRAPS), args: list(0) });
const rough = Array.from({ length: 1000 }, item);
sound = true;
const corpus = [...REVIEWED_ITEMS, ...rough, ...Array.from({ length: 1000 }, item)];
/** A rule's selector with its vendor function `name`; in the `:is()` copy every vendor function inside is `:is()` too. */
const selectorOf = ({ wrap, args }: Item, name: string) =>
  wrap.replace("%", () => `:${name}(${name === "is" ? args.replace(/:-(?:webkit|moz)-any\(/g, ":is(") : args})`);
const tripleOf = (one: Item) => ["-webkit-any", "-moz-any", "is"].map((name) => `${selectorOf(one, name)}{color:red}`).join("");

/** The page: a tree of elements whose tags, classes, IDs, attributes and language come from the corpus's names. */
type Made = { tag: string; parent: number; classes: string[]; id?: string; attributes: [string, string][]; lang?: string };
const NAMES = [...IDENTS.slice(0, 7), "y", "z"];
// For the colours, a state pseudo-class in both copies becomes an attribute the page sets at random (`:hover` →
// `[data-s-hover]`), so a rule that needs a state colours elements too; it weighs the same and keeps the structure.
const STATES = [
  "hover",
  "focus-visible",
  "focus-within",
  "focus",
  "active",
  "visited",
  "link",
  "disabled",
  "enabled",
  "checked",
  "indeterminate",
  "required",
  "optional",
  "invalid",
  "valid",
  "placeholder-shown",
  "read-only",
  "read-write",
  "target",
];
const STATE = new RegExp(`:(${STATES.join("|")})(?![a-zA-Z0-9_(-])`, "g");
const stateless = (selector: string) => selector.replace(STATE, "[data-s-$1]");
const nextState = generator(5623);
const elements: Made[] = [
  // the element of the reviewed `:not()` case
  { tag: "div", parent: -1, classes: ["x", "a"], attributes: [] },
  ...Array.from({ length: 300 }, (_, index): Made => {
    const tag = pick(["div", "span", "p", "th", "td", "li", "section", "input", "div", "span"]);
    return {
      tag,
      parent: index === 0 ? -1 : Math.floor(next() * index),
      classes: [...(chance(0.85) ? ["x"] : []), ...Array.from({ length: Math.floor(next() * 3) }, () => pick(NAMES))],
      ...(chance(0.3) ? { id: pick(NAMES) } : {}),
      attributes: [
        ...Array.from({ length: Math.floor(next() * 3) }, (): [string, string] => [pick(NAMES), pick([...NAMES, "", "v", "a b"])]),
        ...(tag === "input"
          ? [["type", "checkbox"] as [string, string], ...(chance(0.5) ? [["checked", ""] as [string, string]] : [])]
          : []),
      ],
      ...(chance(0.15) ? { lang: "ar" } : {}),
    };
  }),
].map((one) => ({
  ...one,
  attributes: [...one.attributes, ...STATES.filter(() => nextState() < 0.3).map((state): [string, string] => [`data-s-${state}`, ""])],
}));

/** Every selector the `:is()` copy keeps or drops one by one: its arguments and those of nested selector lists. */
const argumentsOf = (args: string): string[] => {
  const found: string[] = [];
  const visit = (node: Node): void => {
    // as written, without only CSS whitespace at its edges: `#a<VT>` stays what the browser reads
    if (node.type === "selector") found.push(String(node).replace(/^[ \t\n\r\f]+|[ \t\n\r\f]+$/g, ""));
    if (selectorParser.isContainer(node)) node.each(visit);
  };
  selectorParser().astSync(args).each(visit);
  return found;
};

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const dropped = corpus.filter((one) => dropVendorAnyCopies(tripleOf(one)) !== tripleOf(one));

test(`${browserName} reads every argument of each :is() copy a vendor copy goes for`, async () => {
  const pieces = [...new Set(dropped.flatMap((one) => argumentsOf(one.args)))];
  const page = await browser.newPage();
  try {
    // the judge itself: it tells a broken argument from a sound one
    const judged = await page.evaluate(
      (probe) => probe.map((selector) => CSS.supports(`selector(${selector})`)),
      ["#1a", "[x=-1]", "a*", "#a\u000b", ".a", "[x=y i]", ":not(.a)"],
    );
    expect(judged).toEqual([false, false, false, false, true, true, true]);
    const unread = await page.evaluate((list) => list.filter((selector) => !CSS.supports(`selector(${selector})`)), pieces);
    console.info(
      `[${browserName}] corpus ${corpus.length}: ${dropped.length} vendor copies go, ${corpus.length - dropped.length} stay; ${pieces.length} arguments read`,
    );
    expect(unread).toEqual([]);
    // the reviewed cases all keep their copy
    expect(dropped.filter((one) => REVIEWED_ITEMS.includes(one))).toEqual([]);
  } finally {
    await page.close();
  }
});

test(`${browserName} gives every element the same colour without the vendor copies that go`, async () => {
  const page = await browser.newPage();
  try {
    await page.setContent("<!doctype html><html><head><style id=probe></style></head><body></body></html>");
    await page.evaluate((list) => {
      const made: HTMLElement[] = [];
      for (const one of list) {
        const element = document.createElement(one.tag);
        if (one.classes.length > 0) element.className = one.classes.join(" ");
        if (one.id) element.id = one.id;
        for (const [name, value] of one.attributes) element.setAttribute(name, value);
        if (one.lang) element.lang = one.lang;
        // an input renders no children, so none of them would take a colour
        const parent = made[one.parent];
        (parent && parent.localName !== "input" ? parent : document.body).append(element);
        made.push(element);
      }
    }, elements);
    /** For each rule, the elements whose colour changes once its vendor copies are gone, and how many it colours. */
    const compare = (rules: { all: string; kept: string }[]) =>
      page.evaluate((rules) => {
        const style = document.getElementById("probe")!;
        const all = [...document.body.querySelectorAll("*")];
        const colours = (css: string) => {
          style.textContent = `* { color: rgb(1, 1, 1) } ${css}`;
          return all.map((element) => getComputedStyle(element).color);
        };
        return rules.map(({ all: before, kept }) => {
          const [a, b] = [colours(before), colours(kept)];
          return {
            changed: a.filter((colour, index) => colour !== b[index]).length,
            coloured: b.filter((c) => c !== "rgb(1, 1, 1)").length,
          };
        });
      }, rules);
    const rulesOf = (one: Item) => {
      const [webkit, moz, is] = ["-webkit-any", "-moz-any", "is"].map((name) => stateless(selectorOf(one, name)));
      const kept = `${is} { color: rgb(0, 0, 255) }`;
      return { all: `${webkit} { color: rgb(255, 0, 0) } ${moz} { color: rgb(0, 255, 0) } ${kept}`, kept };
    };
    // the judge itself: removing the vendor copies of the reviewed `:not()` cases would change an element, also one level
    // down
    // settled: a static page without motion; getComputedStyle reads each sheet's colours as soon as it is set
    const judged = await compare(REVIEWED_ITEMS.slice(-3).map(rulesOf));
    expect(judged.map((one) => one.changed > 0)).toEqual([true, true, true]);
    // settled: as above
    const results = await compare(dropped.map(rulesOf));
    const changed = dropped.filter((_, index) => results[index]!.changed > 0).map(({ wrap, args }) => selectorOf({ wrap, args }, "is"));
    console.info(
      `[${browserName}] ${dropped.length} rules on ${elements.length} elements: ${results.filter((one) => one.coloured > 0).length} colour some, ${results.filter((one) => one.coloured === 0).length} none, ${results.reduce((sum, one) => sum + one.coloured, 0)} element colours compared`,
    );
    expect(changed).toEqual([]);
  } finally {
    await page.close();
  }
});
