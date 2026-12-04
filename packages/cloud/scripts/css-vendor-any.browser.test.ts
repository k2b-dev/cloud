import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import selectorParser, { type Node } from "postcss-selector-parser";
import { browserName, launchBrowser, launchHookMs } from "../../ui/test/browser";
import { dropVendorAnyCopies } from "./css-vendor-any";

// The browser as the judge of `dropVendorAnyCopies`: a vendor copy may go only where the `:is()` copy keeps every
// argument, so each argument it drops for (and each argument of a nested `:is()`, `:where()` or `:not()`) must be a
// selector the engine reads. A fixed seed makes the corpus the same on every run: valid and broken selectors mixed
// (digits and dashes first, `*` and types out of place, escapes, whitespace, namespaces, modifiers, combinators,
// nesting) and the cases of earlier reviews.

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
  return `:${from(["is", "where", "not", "IS"], 3)}(${list(depth + 1)})`;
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
const rough = Array.from({ length: 1000 }, () => list(0));
sound = true;
const corpus = [...REVIEWED, ...rough, ...Array.from({ length: 1000 }, () => list(0))];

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

test(`${browserName} reads every argument of each :is() copy a vendor copy goes for`, async () => {
  const dropped: string[] = [];
  for (const args of corpus) {
    const css = `.x:-webkit-any(${args}){color:red}.x:-moz-any(${args}){color:red}.x:is(${args}){color:red}`;
    if (dropVendorAnyCopies(css) !== css) dropped.push(args);
  }
  const pieces = [...new Set(dropped.flatMap(argumentsOf))];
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
    expect(dropped.filter((args) => REVIEWED.includes(args))).toEqual([]);
  } finally {
    await page.close();
  }
});
