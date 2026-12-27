import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import postcss from "postcss";
import selectorParser, { type Node, type Selector } from "postcss-selector-parser";
import { shippedV2Css, transparentIslands } from "../../scripts/v2-island-css";
import { v2Parts } from "../../scripts/v2-parts";
import { launchBrowser, launchHookMs } from "../../test/browser";

// The shipped sheet writes `:has()` in a form that WebKit asks less often (`TAGGED` and `besideWrappers` in
// scripts/v2-island-css.ts, #7048). That may change what a page costs, never what a rule matches. So this
// builds many trees out of the rules' own selectors, puts wrappers around and between their elements at random (none,
// one, several in a row, empty, with only a space, one in another, first, last), and asks the browser for every rule
// that ships in another form whether both forms match the same elements. The seed is fixed: every run asks the same.
const TREES = 1500;
const STEPS = 60;
const SEED = 7048;

type Tree = { tag: string; classes: string[]; attributes: [string, string][]; children: (Tree | string)[] };

let state = SEED;
/** mulberry32: the next number from 0 to 1 */
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
const element = (tag = "div"): Tree => ({ tag, classes: [], attributes: [], children: [] });

const compounds = (selector: Selector) => {
  const parts: { relation: string; nodes: Node[] }[] = [{ relation: "", nodes: [] }];
  for (const node of selector.nodes)
    if (node.type === "combinator") parts.push({ relation: node.value.trim() || " ", nodes: [] });
    else parts.at(-1)!.nodes.push(node);
  return parts;
};

/** Gives an element what a compound asks of it; what stands beside it because of a `:has(+ …)` comes back. */
const dress = (target: Tree, nodes: readonly Node[]): Tree[] => {
  const after: Tree[] = [];
  for (const node of nodes) {
    if (node.type === "tag") target.tag = node.value;
    if (node.type === "class") target.classes.push(node.value);
    if (node.type === "attribute") target.attributes.push([node.attribute, node.value ?? ""]);
    if (node.type !== "pseudo" || !node.nodes.length || node.value === ":not") continue;
    const inner = compounds(pick(node.nodes));
    if (node.value !== ":has") {
      after.push(...dress(target, inner.at(-1)!.nodes));
      continue;
    }
    const lead = inner[0]!.nodes.length ? undefined : inner[1]!.relation;
    const built = chain(inner.filter((part) => part.nodes.length));
    if (lead === "+" || lead === "~") after.push(...built);
    else target.children.push(...built);
  }
  return after;
};

/** The siblings that a run of compounds describes. */
const chain = (parts: ReturnType<typeof compounds>): Tree[] => {
  const top: Tree[] = [];
  let siblings = top;
  for (const [index, { nodes }] of parts.entries()) {
    const target = element();
    const after = dress(target, nodes);
    siblings.push(target, ...after);
    const next = parts[index + 1]?.relation;
    if (next === ">" || next === " ") siblings = target.children as Tree[];
  }
  return top;
};

/** Puts noise and wrappers into a tree: between its elements, around one to three of them, or nothing. */
const wrap = (children: (Tree | string)[], pool: readonly Tree[], depth = 0): (Tree | string)[] => {
  const out: (Tree | string)[] = [];
  const wrapper = (content: (Tree | string)[]): Tree => ({ ...element(pick(["solid-island", "solid-client"])), children: content });
  const noise = () => {
    if (random() < 0.12) out.push(...Array.from({ length: 1 + Math.floor(random() * 4) }, () => wrapper(random() < 0.1 ? [" "] : [])));
    if (random() < 0.06) out.push({ ...pick(pool), children: [] });
    if (random() < 0.03) out.push(wrapper([{ ...element(), attributes: [["popover", ""]] }]));
  };
  for (let index = 0; index < children.length; ) {
    noise();
    const run = children.slice(index, index + (random() < 0.4 ? 1 + Math.floor(random() * 3) : 1));
    index += run.length;
    const inside = run.map((child) => (typeof child === "string" ? child : { ...child, children: wrap(child.children, pool, depth + 1) }));
    // an application never puts a wrapper into another; the two forms match the same there too
    if (random() < 0.4) out.push(random() < 0.04 ? wrapper([wrapper(inside)]) : wrapper(inside));
    else out.push(...inside);
  }
  noise();
  return out;
};

const selectors = (css: string): string[] => {
  const found: string[] = [];
  postcss.parse(css).walkRules((rule) => {
    if (!/keyframes$/i.test((rule.parent as postcss.AtRule).name ?? "")) found.push(rule.selector);
  });
  return found;
};
// a pseudo-element matches no element, so both forms are asked without it; nothing here is hovered or focused, so both
// are asked as if every element were
const still = (selector: string) =>
  selector.replace(/::[\w-]+(?:\([^)]*\))?/g, "").replace(/:(?:hover|active|focus-visible|focus-within|focus)(?![\w-])/g, ":is(*)");

const source = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const model = selectors(transparentIslands(source, v2Parts()));
const shipped = selectors(shippedV2Css(source));
/** The rules that ship in another form than the model's: [model, shipped]. */
const pairs = model.flatMap((selector, index) => (selector === shipped[index] ? [] : [[still(selector), still(shipped[index]!)] as const]));
const written = selectors(source).filter((_, index) => model[index] !== shipped[index]);
const chains = written.flatMap((selector) => selectorParser().astSync(selector).nodes);
/** Trees that hold what the written rules ask for, with wrappers. */
const plant = (count: number): Tree[] => {
  const seeds = Array.from({ length: count }, () => chain(compounds(pick(chains))));
  const pool = seeds.flat();
  return seeds.map((tree) => ({ ...element(), children: wrap(tree, pool) }));
};

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** An empty page that can build a tree (`build`). */
const open = async () => {
  const page = await browser.newPage();
  await page.setContent('<!doctype html><html><body class="k2-ui"></body></html>');
  await page.evaluate(() => {
    const build = (tree: Tree | string): Element | Text => {
      if (typeof tree === "string") return document.createTextNode(tree);
      const made = document.createElement(tree.tag);
      made.className = tree.classes.join(" ");
      for (const [name, value] of tree.attributes) made.setAttribute(name, value);
      made.append(...tree.children.map(build));
      return made;
    };
    Object.assign(window, { build });
  });
  return page;
};
type Harness = { build: (tree: Tree | string) => Element };

test("the form that ships matches the same elements as the form the model describes, in random trees with wrappers", async () => {
  expect(shipped.length).toBe(model.length);
  expect(pairs.length).toBeGreaterThan(20);
  const page = await open();
  try {
    const result = await page.evaluate(
      ({ trees, pairs }) => {
        document.body.append(...trees.map((window as unknown as Harness).build));
        const wrong: string[] = [];
        let hit = 0;
        let matches = 0;
        for (const [model, shipped] of pairs) {
          const expected = [...document.querySelectorAll(model)];
          const actual = [...document.querySelectorAll(shipped)];
          matches += expected.length;
          if (expected.length) hit++;
          if (expected.length !== actual.length || expected.some((found, index) => found !== actual[index])) wrong.push(shipped);
        }
        return { wrong, hit, matches };
      },
      { trees: plant(TREES), pairs },
    );
    console.log(`island-css match: ${pairs.length} rules, ${result.hit} matched, ${result.matches} matches in ${TREES} trees`);
    expect(result.wrong).toEqual([]);
    // the trees do reach the rules: most of them match something
    expect(result.hit / pairs.length).toBeGreaterThan(0.8);
  } finally {
    await page.close();
  }
}, 60_000);

// A match on a tree that stands still says nothing about a page that changes: a browser asks a rule again only where it
// knows that a change can matter, and the shipped form narrows that. So two pages, one with each form, go through the
// same changes, and after each one every element has the same rules in both.
test("after every change of a page, the form that ships has restyled the same elements as the model's", async () => {
  const start = plant(60);
  const changes = Array.from({ length: STEPS }, () => ({ at: random(), place: random(), kind: random(), tree: pick(plant(4)) }));
  const run = async (form: 0 | 1) => {
    const page = await open();
    try {
      // settled: nothing here moves or loads; each look comes right after its change, which is the question
      return await page.evaluate(
        ({ start, changes, rules }) => {
          const { build } = window as unknown as Harness;
          for (const index of rules.keys()) CSS.registerProperty({ name: `--rule-${index}`, syntax: "*", inherits: false });
          const sheet = document.createElement("style");
          sheet.textContent = rules.map((rule, index) => `${rule}{--rule-${index}:1}`).join("\n");
          document.head.append(sheet);
          document.body.append(...start.map(build));
          const look = () => {
            void document.body.offsetHeight;
            return [...document.body.querySelectorAll("*")].map((element) => {
              const style = getComputedStyle(element);
              return rules.flatMap((_, index) => (style.getPropertyValue(`--rule-${index}`) ? [index] : [])).join(" ");
            });
          };
          const seen = [look()];
          for (const { at, place, kind, tree } of changes) {
            const all = [...document.body.querySelectorAll("*")];
            const wrappers = all.filter((element) => element.localName.startsWith("solid-"));
            const from = kind < 0.6 && wrappers.length ? wrappers : all;
            const target = from[Math.floor(at * from.length)]!;
            const child = target.children[Math.floor(place * (target.children.length + 1))] ?? null;
            if (kind < 0.1 || kind > 0.95) target.replaceChildren();
            else if (kind < 0.3 || kind > 0.85) child?.remove();
            else target.insertBefore(build(tree).firstChild!, child);
            seen.push(look());
          }
          return seen;
        },
        { start, changes, rules: asked.map((pair) => pair[form]) },
      );
    } finally {
      await page.close();
    }
  };
  // every third rule, so that the test stays short
  const asked = pairs.filter((_, index) => index % 3 === 0);
  const [expected, actual] = [await run(0), await run(1)];
  const rules = new Set(expected.flat().flatMap((rules) => rules.split(" ").filter(Boolean)));
  const changed = expected.filter((step, index) => index > 0 && step.join() !== expected[index - 1]!.join()).length;
  console.log(`island-css live: ${asked.length} rules, ${rules.size} matched, ${changed} of ${STEPS} changes changed a match`);
  const wrong = expected.findIndex((step, index) => step.join("|") !== actual[index]!.join("|"));
  expect(wrong, "the first change after which the pages differ").toBe(-1);
  // the changes do reach the rules
  expect(rules.size).toBeGreaterThan(asked.length / 4);
  expect(changed).toBeGreaterThan(STEPS / 4);
}, 60_000);
