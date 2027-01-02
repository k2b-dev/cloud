import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions } from "playwright";
import postcss from "postcss";
import selectorParser, { type Selector, type Node as SelectorNode } from "postcss-selector-parser";
import { placeMarks, shippedV2Css, transparentIslands } from "../../scripts/v2-island-css";
import { v2Parts } from "../../scripts/v2-parts";
import { browserName, launchBrowser, launchHookMs } from "../../test/browser";

// The shipped sheet writes `:has()` in a form that WebKit asks less often (`TAGGED` in
// scripts/v2-island-css.ts, #7048), and a last place beside one in a form that WebKit asks again (`notedLastPlaces`
// there, #6808). That may change what a page costs, never what a rule matches. So this
// builds many trees out of the rules' own selectors, puts wrappers around and between their elements at random (none,
// one, several in a row, empty, with only a space, one in another, first, last), and asks the browser for every rule
// that ships in another form whether both forms match the same elements. The seed is fixed: every run asks the same.
const TREES = 1500;
const PAGES = 1000;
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
  const parts: { relation: string; nodes: SelectorNode[] }[] = [{ relation: "", nodes: [] }];
  for (const node of selector.nodes)
    if (node.type === "combinator") parts.push({ relation: node.value.trim() || " ", nodes: [] });
    else parts.at(-1)!.nodes.push(node);
  return parts;
};

/** Gives an element what a compound asks of it; what stands beside it because of a `:has(+ …)` comes back. */
const dress = (target: Tree, nodes: readonly SelectorNode[]): Tree[] => {
  const after: Tree[] = [];
  for (const node of nodes) {
    if (node.type === "tag") target.tag = node.value;
    if (node.type === "class") target.classes.push(node.value);
    if (node.type === "attribute") target.attributes.push([node.attribute, node.value ?? ""]);
    // only a box can be checked, and its attribute checks it, also in a copy
    if (node.type === "pseudo" && node.value === ":checked") {
      target.tag = "input";
      target.attributes.push(["type", "checkbox"], ["checked", ""]);
    }
    // what is not the last or not the only child has something after it
    if (node.type === "pseudo" && /^:not\(:(?:last|only)-child\)$/.test(String(node).trim())) after.push(element());
    // and what is not the last, or not the only one, of some siblings has one of them after it
    const not = node.type === "pseudo" && node.value === ":not" ? node.nodes[0]?.nodes : undefined;
    const among = not?.find((each) => each.type === "pseudo" && each.value === ":nth-last-child");
    if (among?.type === "pseudo") {
      const later = element();
      after.push(later, ...dress(later, compounds(pick(among.nodes)).at(-1)!.nodes));
    }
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
// are asked as if every element were, and never as if none were
const still = (selector: string) =>
  selector
    .replace(/::[\w-]+(?:\([^)]*\))?/g, "")
    .replace(/:not\(:(?:hover|active|focus-visible|focus-within|focus)\)/g, "")
    .replace(/:(?:hover|active|focus-visible|focus-within|focus)(?![\w-])/g, ":is(*)");

const source = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const model = selectors(transparentIslands(source, v2Parts()));
const shipped = selectors(shippedV2Css(source));
/** The rules that ship in another form than the model's: [model, shipped]. */
const pairs = model.flatMap((selector, index) => (selector === shipped[index] ? [] : [[still(selector), still(shipped[index]!)] as const]));
const written = selectors(source).filter((_, index) => model[index] !== shipped[index]);
/** A selector without the `:is()` that holds a path (`:is(.a > .b, .c) > .d`): one selector for each of its options. */
const unfold = (selector: Selector): Selector[] => {
  const choice = selector.nodes.find(
    (node) =>
      node.type === "pseudo" && node.value === ":is" && node.nodes.some((option) => option.some((part) => part.type === "combinator")),
  );
  if (choice?.type !== "pseudo") return [selector];
  const at = selector.index(choice);
  const [before, behind] = [selector.nodes.slice(0, at), selector.nodes.slice(at + 1)].map((nodes) => nodes.map(String).join(""));
  return choice.nodes.flatMap((option) =>
    selectorParser()
      .astSync(`${before}${String(option).trim()}${behind}`)
      .nodes.flatMap(unfold),
  );
};
/** The selectors of each of these rules as written. */
const chainsOf = written.map((selector) => selectorParser().astSync(selector).nodes.flatMap(unfold));
const chains = chainsOf.flat();
/** A tree that holds what one of these selectors asks for, in one of three without wrappers. */
const plantOf = (chains: Selector[]): Tree => {
  const seed = chain(compounds(pick(chains)));
  return { ...element(), children: random() < 0.33 ? seed : wrap(seed, seed) };
};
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
const open = async (options: BrowserContextOptions = { viewport: { width: 1440, height: 900 } }) => {
  const page = await browser.newPage(options);
  // without this line a phone lays a page out 980 px wide
  await page.setContent(
    '<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body class="k2-ui"></body></html>',
  );
  await page.evaluate(() => {
    const build = (tree: Tree | string): Element | Text => {
      if (typeof tree === "string") return document.createTextNode(tree);
      const made = document.createElement(tree.tag);
      made.className = tree.classes.join(" ");
      for (const [name, value] of tree.attributes) made.setAttribute(name, value);
      // a parser never puts anything into a field, and a browser never draws what stands in one
      if (tree.tag !== "input") made.append(...tree.children.map(build));
      return made;
    };
    Object.assign(window, { build });
  });
  return page;
};
type Harness = { build: (tree: Tree | string) => Element };

test("the form that ships matches the same elements as the form the model describes, in random trees with wrappers", async () => {
  // the last rule only keeps WebKit up to date and matches nothing (`placeMarks`)
  expect(shipped.length).toBe(model.length + 1);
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
// knows that a change can matter. So the tests below change a page and compare it after each change with a fresh copy
// of itself in another document, which the browser has to read anew. They use the whole shipped sheet, because in
// WebKit one rule can keep another up to date (`placeMarks` in scripts/v2-island-css.ts).
const changedAt = model.flatMap((selector, index) => (selector === shipped[index] ? [] : [index]));
/** A shipped sheet; each rule in another form than the model's also says where it applies, with `everywhere` on every width. */
const marked = (css: string, everywhere: boolean) => {
  const root = postcss.parse(css);
  let index = -1;
  root.walkRules((rule) => {
    if (/keyframes$/i.test((rule.parent as postcss.AtRule).name ?? "")) return;
    index++;
    const at = changedAt.indexOf(index);
    if (at < 0) return;
    rule.selector = still(rule.selector);
    rule.append({ prop: `--rule-${at}`, value: "1" });
    for (let around = everywhere ? rule.parent : undefined; around?.type === "atrule"; around = around.parent as typeof around) {
      const query = around as postcss.AtRule;
      if (query.name === "media" || query.name === "container") Object.assign(query, { name: "media", params: "all" });
    }
  });
  return root.toString();
};
type Live = {
  build: (tree: Tree | string) => Element;
  look: () => void;
  outdated: (rules?: number[]) => { rules: number[]; applied: number[][] };
};

/** A page with a shipped sheet that can tell which rules it applies differently from a fresh copy of itself. */
const live = async (width?: number, sheet = shippedV2Css(source)) => {
  const page = await open(width === 390 ? { viewport: { width, height: 844 }, hasTouch: true, isMobile: true } : undefined);
  // settled: nothing here moves or loads; each look comes right after its change, which is the question
  await page.evaluate(
    ({ css, count }) => {
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;border:0";
      document.documentElement.append(frame);
      const copy = frame.contentDocument!;
      copy.body.className = "k2-ui";
      const every = Array.from({ length: count }, (_, rule) => rule);
      for (const doc of [document, copy]) {
        const sheet = doc.createElement("style");
        sheet.textContent = css;
        doc.head.append(sheet);
        const view = doc.defaultView as unknown as typeof globalThis;
        for (const rule of every) view.CSS.registerProperty({ name: `--rule-${rule}`, syntax: "*", inherits: false });
      }
      const applied = (doc: Document, rules: number[]) => {
        void doc.body.offsetHeight;
        return [...doc.body.querySelectorAll("*")].map((element) => {
          const style = doc.defaultView!.getComputedStyle(element);
          return rules.filter((rule) => style.getPropertyValue(`--rule-${rule}`));
        });
      };
      const outdated = (rules = every) => {
        const shown = applied(document, rules);
        copy.body.replaceChildren(...[...document.body.childNodes].map((node) => copy.importNode(node, true)));
        const fresh = applied(copy, rules);
        const wrong = fresh.flatMap((right, at) => rules.filter((rule) => right.includes(rule) !== shown[at]!.includes(rule)));
        return { rules: [...new Set(wrong)], applied: fresh };
      };
      Object.assign(window, { look: () => void applied(document, every), outdated });
    },
    { css: marked(sheet, width === undefined), count: pairs.length },
  );
  return page;
};
const named = (rules: number[]) => rules.map((rule) => written[rule]);

const row = '<div class="k2-row"><span class="k2-row-main">Zeile</span></div>';
const notice = '<div class="k2-notice"><span class="k2-notice-text">Hinweis</span></div>';
const bar = '<div class="k2-bar"><div class="k2-bar-start"><button class="k2-btn">Mehr</button></div></div>';
const field = '<div class="k2-field"><div class="k2-flabel"><label>Feld</label></div><div class="k2-input"><input></div></div>';
const island = (content: string, tag = "solid-island") => `<${tag}>${content}</${tag}>`;
/** A band before a table, which takes the line of the last toolbar in it. */
const beforeTable = (content: string) =>
  `<div class="k2-pane"><div class="k2-slot">${content}</div><div class="k2-scroll"><div class="k2-table-scroll" data-phone=""></div></div></div>`;
/** What stands on the page, where something comes (at both ends there, and after each island), and what comes. */
const PLACES: [name: string, html: string, into: string, added: string][] = [
  ["a row after the notice that ends a section", `<div class="k2-sec">${notice}</div>`, ".k2-sec", row],
  ["a field after the notice that ends a section", `<div class="k2-sec">${notice}</div>`, ".k2-sec", field],
  ["a list after the notice that ends a section", `<div class="k2-sec">${notice}</div>`, ".k2-sec", `<div class="k2-list">${row}</div>`],
  ["a field after an island with that notice", `<div class="k2-sec">${island(notice)}</div>`, ".k2-sec", field],
  ["a field after that notice in its island", `<div class="k2-sec">${island(notice)}</div>`, "solid-island", field],
  ["a second bar in a band", `<div class="k2-band">${bar}</div>`, ".k2-band", bar],
  ["a bar after the notice of a band", `<div class="k2-band">${notice}</div>`, ".k2-band", bar],
  [
    "a second button in a notice with a title",
    '<div class="k2-notice" data-title="" data-deeds=""><span class="k2-notice-text"><button class="k2-btn">Mehr</button></span></div>',
    ".k2-notice-text",
    '<button class="k2-btn">Weniger</button>',
  ],
  ["something before the mark that leads a link", '<a class="k2-link"><span class="k2-mk"></span>Name</a>', ".k2-link", "<span>Neu</span>"],
  [
    "a row before the chosen row in an island",
    `<div class="k2-list">${row}${island(row.replace(">", " data-selected=''>"))}</div>`,
    "solid-island",
    row,
  ],
  [
    "something beside a bar in the foot of a page, in an island",
    `<div class="k2-pane"><div class="k2-scroll"><div data-slot="foot"><div class="k2-bar"><div class="k2-bar-end">${island('<div data-k2-part="Bar"><div class="k2-bar-start"></div><div></div></div>')}</div></div></div></div></div>`,
    ".k2-bar-end",
    "<div></div>",
  ],
  [
    "a button beside a button in the foot of a sheet, in an island",
    `<div class="k2-dialog" data-presentation="sheet"><div data-slot="foot"><div class="k2-bar"><div class="k2-bar-end">${island('<button class="k2-btn">Ja</button>')}</div></div></div></div>`,
    ".k2-bar-end",
    '<button class="k2-btn">Nein</button>',
  ],
  [
    "something beside the arrow of a menu button in a head, in an island",
    `<div data-slot="head"><div class="k2-bar"><div class="k2-bar-end"><button class="k2-btn" data-menu=""><i class="k2-icon"></i>${island('<i class="k2-icon"></i>')}</button></div></div></div>`,
    ".k2-btn",
    "<span></span>",
  ],
  [
    "a pane beside a pane with a fixed foot",
    '<div class="k2-split"><div class="k2-pane"><div class="k2-scroll"><div class="k2-sec"></div><div data-slot="foot" data-foot-fixed=""></div></div></div></div>',
    ".k2-split",
    '<div class="k2-pane"></div>',
  ],
  ...["k2-bar", "k2-fbar"].flatMap((name) => {
    const alone = `<div class="${name}"></div>`;
    return [
      ["solid-island", island(alone)],
      ["solid-client", island(alone, "solid-client")],
      ["an island in another", island(island(alone, "solid-client"))],
    ].map(([around, held]): (typeof PLACES)[number] => [
      `something beside a ${name} before a table, in ${around}`,
      beforeTable(held!),
      ".k2-slot",
      "<div></div>",
    ]);
  }),
];

test.each([1440, 390])(
  "at %d px a page shows what a fresh page shows after something comes and goes at an end or after an island",
  async (width) => {
    const page = await live(width);
    try {
      // settled: nothing here moves or loads; each look comes right after its change, which is the question
      const result = await page.evaluate((places) => {
        const { look, outdated } = window as unknown as Live;
        return places.flatMap(([name, html, into, added]) => {
          const template = document.createElement("template");
          template.innerHTML = html;
          const islands = [...template.content.querySelectorAll("solid-island, solid-client")];
          const spots = [
            { where: "prepend", of: into, at: 0 } as const,
            { where: "append", of: into, at: 0 } as const,
            ...islands.map((_, at) => ({ where: "after", of: "solid-island, solid-client", at }) as const),
          ];
          return spots.flatMap(({ where, of, at }) => {
            document.body.innerHTML = html;
            look();
            template.innerHTML = added;
            const element = template.content.firstElementChild!;
            document.querySelectorAll(of)[at]![where](element);
            const came = outdated().rules;
            element.remove();
            const went = outdated().rules;
            return came.length || went.length ? [{ name, where, at, came, went }] : [];
          });
        });
      }, PLACES);
      expect(result.map((each) => ({ ...each, came: named(each.came), went: named(each.went) }))).toEqual([]);
    } finally {
      await page.close();
    }
  },
  60_000,
);

/** For each rule in another form `EACH` random trees that hold what it asks for. */
const EACH = 60;
const plantEach = () => {
  state = SEED;
  return chainsOf.map((chains) => Array.from({ length: EACH }, () => plantOf(chains)));
};

// The test after this one needs a tree that the rule matches. If only a few of `EACH` do, a new rule elsewhere, which
// draws other trees, can leave none and turn that test red by chance. Then `dress` must give the trees what the rule asks
// for. The rarest rule had a mean of 23 over 51 start numbers and never fewer than 16; one that `dress` missed had 3.
test("each rule in another form matches many of its random trees, whatever the start number", async () => {
  const page = await open();
  try {
    const met = await page.evaluate(
      ({ trees, matchers }) =>
        matchers.map((matcher, rule) => {
          const { build } = window as unknown as Harness;
          return trees[rule]!.filter((tree) => {
            document.body.replaceChildren(build(tree));
            return document.querySelector(matcher);
          }).length;
        }),
      { trees: plantEach(), matchers: pairs.map(([, matcher]) => matcher) },
    );
    console.log(`island-css match: of ${EACH} trees for a rule, at least ${Math.min(...met)} match`);
    expect(met.flatMap((count, rule) => (count < 8 ? [{ rule: written[rule], count }] : []))).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

// every fourth rule in each part, so that no part comes near its limit
test.each([0, 1, 2, 3])(
  "every rule in another form stays up to date while elements come and go around it (part %d of 0 to 3)",
  async (part) => {
    const asked = pairs.flatMap((pair, rule) => (rule % 4 === part ? [{ rule, matcher: pair[1] }] : []));
    const trees = plantEach();
    const page = await live();
    try {
      // settled: as above
      const result = await page.evaluate(
        ({ trees, asked }) => {
          const { build, look, outdated } = window as unknown as Live;
          const wrong: { rule: number; change: string }[] = [];
          const unasked: number[] = [];
          const steady: number[] = [];
          for (const { rule, matcher } of asked) {
            let grown = 0;
            const seen = new Set<string>();
            for (const tree of trees[rule]!) {
              if (grown === 2) break;
              document.body.replaceChildren(build(tree));
              if (!document.querySelector(matcher)) continue;
              grown++;
              const count = Math.min(document.body.querySelectorAll("*").length, 10);
              // each change on a page of its own: an earlier one can make WebKit ask again what it would forget
              const onFresh = (at: number, change: (element: Element, check: (what: string) => void) => void) => {
                document.body.replaceChildren(build(tree));
                look();
                const element = document.body.querySelectorAll("*")[at]!;
                const name = `<${element.localName} class="${element.className}">`;
                change(element, (what) => {
                  const { rules, applied } = outdated([rule]);
                  if (rules.length) wrong.push({ rule, change: `${name}: ${what}` });
                  seen.add(String(applied.filter((rules) => rules.length).length));
                });
              };
              const comes = (what: string, make: (element: Element) => Element, before: boolean) => {
                for (let at = 0; at < count; at++)
                  onFresh(at, (element, check) => {
                    const added = make(element);
                    if (before) element.before(added);
                    else element.after(added);
                    check(`${what} came`);
                    added.remove();
                    check(`${what} went`);
                  });
              };
              comes("an element before", () => document.createElement("div"), true);
              comes("an element after", () => document.createElement("div"), false);
              comes("an empty wrapper after", () => document.createElement("solid-island"), false);
              comes("a copy before", (element) => element.cloneNode(true) as Element, true);
              for (let at = 0; at < count; at++)
                onFresh(at, (element, check) => {
                  const parent = element.parentElement!;
                  const next = element.nextSibling;
                  element.remove();
                  check("went");
                  parent.insertBefore(element, next);
                  check("came back");
                });
            }
            if (!grown) unasked.push(rule);
            else if (seen.size < 2) steady.push(rule);
          }
          return { wrong, unasked, steady };
        },
        { trees, asked },
      );
      expect(result.wrong.slice(0, 10).map((each) => ({ ...each, rule: written[each.rule] }))).toEqual([]);
      // a rule that never matches, or matches the same after every change, is not checked
      expect(named(result.unasked)).toEqual([]);
      expect(named(result.steady)).toEqual([]);
    } finally {
      await page.close();
    }
  },
  120_000,
);

/** The rules that ask for a place in a `:has()`, which is what a change at an end can leave outdated. */
const placed = chainsOf.map((chains) => chains.filter((each) => /:has\(.*-child/s.test(String(each)))).filter((chains) => chains.length);
const drawPages = () => {
  const tree = () => plantOf(pick(placed));
  return Array.from({ length: PAGES }, () => ({
    start: tree(),
    changes: Array.from({ length: 2 }, () => ({ at: random(), first: random() < 0.5, goes: random() < 0.4, tree: tree() })),
  }));
};
/** The first random page that shows another look than a fresh copy after one of its changes, with a shipped sheet. */
const outdatedPage = async (sheet?: string, rounds = 1) => {
  state = SEED;
  const page = await live(undefined, sheet);
  // settled: as above
  const search = (pages: ReturnType<typeof drawPages>) =>
    page.evaluate((pages) => {
      const { build, look, outdated } = window as unknown as Live;
      for (const [index, { start, changes }] of pages.entries()) {
        document.body.replaceChildren(build(start));
        look();
        for (const { at, first, goes, tree } of changes) {
          // at an end beside a random element
          const all = document.body.querySelectorAll("*");
          const parent = all[Math.floor(at * all.length)]?.parentElement ?? document.body;
          if (goes) (first ? parent.firstElementChild : parent.lastElementChild)?.remove();
          else parent.insertBefore(build(tree), first ? parent.firstChild : null);
          const { rules } = outdated();
          if (rules.length) return { page: index, rules };
        }
      }
    }, pages);
  try {
    for (let round = 0; round < rounds; round++) {
      const found = await search(drawPages());
      if (found) return { page: round * PAGES + found.page, rules: named(found.rules) };
    }
  } finally {
    await page.close();
  }
};

test("random pages stay up to date through random changes at an end", async () => {
  expect(await outdatedPage()).toBeUndefined();
}, 120_000);

// The pages are drawn from the rules, so a new rule draws others. This shows that they still find what they are for:
// without the part of the last rule for elements, or without the one for wrappers, WebKit keeps an old look on one of
// them. When this fails after an update of WebKit, it no longer needs that part. Without the part for wrappers only
// about 3 of `PAGES` do, and another start number or a new rule can leave none. So it draws more until it finds one.
test.skipIf(browserName !== "webkit").each(["elements", "wrappers"])(
  "without the marks for %s, one of the same random pages shows an old look in WebKit",
  async (part) => {
    const sheet = postcss.parse(shippedV2Css(source));
    const gate = sheet.last as postcss.AtRule;
    expect(String(gate)).toBe(placeMarks(shippedV2Css(source)));
    const last = gate.first as postcss.Rule;
    const all = selectorParser().astSync(last.selector).nodes.map(String);
    const left = all.filter((selector) => /solid-(island|client)/.test(selector) === (part === "elements"));
    expect(left.length).toBeGreaterThan(0);
    expect(left.length).toBeLessThan(all.length);
    last.selector = left.join(",");
    expect(await outdatedPage(String(sheet), 4)).toBeDefined();
  },
  120_000,
);
