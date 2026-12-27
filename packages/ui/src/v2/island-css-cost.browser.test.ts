import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { placeMarks, shippedV2Css, transparentIslands } from "../../scripts/v2-island-css";
import { v2Parts } from "../../scripts/v2-parts";
import { browserName, launchBrowser, launchHookMs, settled } from "../../test/browser";

// Guards for v2.css as it ships, with every relation also through an island wrapper (scripts/v2-island-css.ts).
//
// Cost (W2, Notebooks graph): the sheet of #4193 made WebKit restyle a page that draws an SVG of 300 nodes anew in
// every frame about 20 times as long as the plain sheet, so its frames, taps, keys and `load` waited. The test times
// the style and layout of 300 new nodes synchronously (`offsetHeight` and a computed style after each redraw; a time
// per frame would sit on the 16.7 ms of a frame and see nothing below it), the best of three batches after a warm-up,
// the plain and the shipped sheet one right after the other in the same browser, in three passes, and keeps the
// median of the three ratios: a busy moment of the machine that hits one sheet of one pass moves neither way. It
// prints the ratios, so CI logs add data points.
//
// The thresholds come from these ratios on the test VM, the Playwright container at --cpus 0.5 / 1 / 2 and three runs
// at once at --cpus 1:
//   WebKit    :has() questions WebKit can key (#4860, 30.11.2026)       3.1–3.4 (main before: 4.6–4.9 in the same image)
//             inner parts without a wrapper's way (#4339, 26.11.2026)  2.9 / 2.6 / 2.6, at once 1.6–2.9
//             one selector list per rule (#4329, 26.11.2026)           1.9 / 3.0–3.4 / 3.2, at once 2.0–3.4
//             one :is() per rule (#4193)                               14.9 / 20.4–22.4 / 22.1, at once 13.2–14.0
//   Chromium  #4339 1.6 / 1.6 / 1.6, at once 1.2 (and once 3.9, a busy moment that hit only the plain sheet)
//             #4329 1.3 / 1.6 / 1.6, at once 1.2–1.8   #4193 2.9 / 2.7 / 2.6, at once 2.1–4.0
// WebKit fails above 6, from the ratios in CI's WebKit jobs on 2026-12-04 (the test prints the runner's CPU since then).
// The sheet with #5646 (f4d0682101 to 4d21cf4f16) read 4.51–5.13 in 10 runs (p50 4.78, p95 and max 5.13 at 4df51db7ea,
// highest single pass 5.29); the 57 runs before it 3.91–4.41 (p50 4.10, p95 4.36). The level follows the runner's CPU,
// not its load: the three passes of one run lie within 0.5, but runs whose plain sheet takes about 60 ms read 4.8–5.1
// and those at about 105 ms 4.5–4.6, so more passes would not narrow it. 6 is above the fast runners' highest with room for a busy one and below half the lowest of
// #4193's. The ratio also grows with the sheet (on the test VM 3.18 at 00bca3049d on 30.11. and 4.50 at 71ca354a8b,
// while the shipped sheet's time more than doubled) and rises when a change makes both sheets faster: #5646 cut the
// plain sheet's time by 22 % and the shipped one's by 12 %, and moved the ratio from 4.02 to 4.50.
// At 9d58bf9ba3 (09.12.2026) it read 5.50–5.66 in 10 runs on the test VM (passes 5.32–5.74) and 6.04 in a CI job: five
// rules of the phone split asked `:has(+ .k2-seam:not(:last-child))`, which WebKit asks again whenever any element gets
// children, inside an `@media` that does not apply too. Asking the pane's own place instead read 3.58–3.68 (#5652).
// What WebKit pays most for is a `:has()` it cannot key: an argument whose subject is no class (an attribute alone,
// `:not(…)`, `*`) or one that steps over empty islands (`:empty`), which it asks again for every node any page
// inserts. Give such a subject its class (`.k2-slot:where([data-slot="status"])` keeps the specificity of the attribute)
// or mark parts of one primitive `/* one primitive: … */` (#4860). In Chromium #4193's sheet and today's overlap under load, so it fails only above 3, a sheet clearly
// costlier than today's. WebKit still pays four to five times the plain sheet's time; most of it is the ways through
// a wrapper that an app's content needs (`A > W > B`).
const limit = browserName === "webkit" ? 6 : 3;
//
// Single insertions (#7048): a redraw in one go hides what each new element costs, because WebKit asks a rule once per
// change. Before #7048 a letter in the SQL console held the page for a second while the redraw above stayed within its
// limit. The ratios of 40 rows put in one by one, on 27.12.2026 on CI runners and on the test VM:
//   WebKit    before 6.2–7.9 / 7.1–7.9   named places in `:has()` 1.7–2.1 / 1.4–2.1
//   Chromium  before – / 2.5–2.6         named places in `:has()` 2.4–2.5 / 2.1–2.8
// 4.5 is more than twice what WebKit needs now and well below the lowest from before. Chromium never paid for it: its
// limit only catches a sheet clearly costlier than today's.
const insertLimit = browserName === "webkit" ? 4.5 : 4;

const plain = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const shipped = shippedV2Css(plain);

// v2 sections with fields, some in islands and one empty island, a list, and beside them the graph's SVG
const field = (i: number) =>
  `<div class="k2-field" data-k2-part="Field"><div class="k2-flabel"><label>Feld ${i}</label></div><div class="k2-input"><input aria-label="Feld ${i}"></div></div>`;
const section = (s: number) => {
  let body = `<div class="k2-sh"><h3>Abschnitt ${s}</h3></div>`;
  for (let i = 0; i < 6; i++) body += i % 2 ? `<solid-island>${field(i)}</solid-island>` : field(i);
  body += `<solid-island></solid-island><div class="k2-choices"><label class="k2-choice"><input type="radio">A</label></div>`;
  return `<section class="k2-sec" data-k2-part="Section">${body}</section>`;
};
const rows = Array.from(
  { length: 30 },
  (_, i) => `<div class="k2-row" data-k2-part="Row"><span class="k2-row-main">Zeile ${i}</span></div>`,
).join("");
/** A row as applications fill their lists with: a sign, two words and a button. */
const appRow = (i: number) =>
  `<div class="k2-row" data-k2-part="Row"><span class="k2-row-lead"><i class="k2-icon"></i></span><span class="k2-row-main"><span>Zeile</span><span>${i}</span></span><button class="k2-btn" type="button" data-k2-part="Button" data-variant="text">Mehr</button></div>`;
const page = (css: string, body: string) =>
  `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style></head><body class="k2-ui">${body}</body></html>`;
const graphPage = (css: string) =>
  page(
    css,
    `<div class="k2-ws" data-k2-workspace=""><div class="k2-ws-main"><div class="k2-split">` +
      `<section class="k2-pane"><div class="k2-scroll">${Array.from({ length: 6 }, (_, s) => section(s)).join("")}<div class="k2-list">${rows}</div></div></section>` +
      `<div class="k2-seam"></div>` +
      `<section class="k2-pane"><div class="k2-scroll"><section class="k2-sec"><div class="k2-canvas"><svg width="800" height="600"><g id="graph"></g></svg></div></section></div></section>` +
      `</div></div></div>`,
  );

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

// A virtual slot owns its divider. Mounting a menu beside its row should cost the same whether that row has
// text alone or a whole subtree. Count styled elements, independent of the speed of the test machine.
test.skipIf(browserName !== "chromium")(
  "menus beside virtual rows leave the contents of each row alone",
  async () => {
    const slots = 22;
    const styled = async (width: number, content: string) => {
      const tab = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        const slot = `<div class="k2-virtual-item"><div class="k2-row" data-lines="3">${content}</div></div>`;
        await tab.setContent(page(shipped, `<div class="k2-list">${slot.repeat(slots)}</div>`));
        await settled(tab);
        const trace = await tab.context().newCDPSession(tab);
        let count = 0;
        trace.on("Tracing.dataCollected", ({ value }) => {
          for (const event of value) {
            if (event.name !== "UpdateLayoutTree") continue;
            const args: unknown = event.args;
            if (args && typeof args === "object" && "elementCount" in args && typeof args.elementCount === "number")
              count = Math.max(count, args.elementCount);
          }
        });
        await trace.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline" });
        await tab.evaluate(() => {
          for (const item of document.querySelectorAll(".k2-virtual-item")) {
            const menu = document.createElement("div");
            menu.popover = "manual";
            item.append(menu);
          }
        });
        await settled(tab);
        const done = new Promise((resolve) => trace.once("Tracing.tracingComplete", resolve));
        await trace.send("Tracing.end");
        await done;
        return count;
      } finally {
        await tab.close();
      }
    };
    for (const width of [1440, 390]) {
      const bare = await styled(width, "Name");
      expect(bare).toBeGreaterThanOrEqual(slots);
      const lines = '<div class="k2-row-l1"><span class="k2-row-title">Name</span></div><div class="k2-row-l2">Betreff</div>';
      expect(await styled(width, lines), `${width} px`).toBeLessThanOrEqual(bare);
    }
  },
  60_000,
);

test("a descendant in :has() stays below its anchor through an island", async () => {
  const tab = await browser.newPage();
  try {
    const css = transparentIslands(".root:has(.group > .child){--match:yes}");
    await tab.setContent(
      page(
        css,
        '<div class="root group"><div class="child"></div></div>' +
          '<div class="root"><div class="group"><div class="child"></div></div></div>' +
          '<div class="root"><div class="group"><solid-island><div class="child"></div></solid-island></div></div>' +
          '<div class="root"><div class="group"><solid-client><div class="child"></div></solid-client></div></div>',
      ),
    );
    await settled(tab);
    const matched = await tab
      .locator(".root")
      .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).getPropertyValue("--match")));
    expect(matched).toEqual(["", "yes", "yes", "yes"]);
  } finally {
    await tab.close();
  }
});

/** Milliseconds to style and lay out 20 redraws of the graph's 300 nodes, the best of three batches after a warm-up. */
const styleTime = async (css: string): Promise<number> => {
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await tab.setContent(graphPage(css));
    // settled: the redraws and the style and layout they cause are what is timed, warm-up included
    return await tab.evaluate(() => {
      const graph = document.getElementById("graph")!;
      const ns = "http://www.w3.org/2000/svg";
      // as Solid's `For` does with new objects: every node new, then the page asks for its layout and a style
      const redraw = (f: number) => {
        const nodes = document.createDocumentFragment();
        for (let i = 0; i < 300; i++) {
          const node = document.createElementNS(ns, i % 2 ? "circle" : "line");
          node.setAttribute("class", i % 2 ? "notebook-graph__node" : "notebook-graph__edge");
          node.setAttribute(i % 2 ? "cx" : "x1", String((i * 7 + f) % 800));
          nodes.append(node);
        }
        graph.replaceChildren(nodes);
        void document.body.offsetHeight;
        void getComputedStyle(graph.lastElementChild!).color;
      };
      for (let f = 0; f < 5; f++) redraw(f);
      let best = Number.POSITIVE_INFINITY;
      for (let batch = 0; batch < 3; batch++) {
        const start = performance.now();
        for (let f = 0; f < 20; f++) redraw(f);
        best = Math.min(best, performance.now() - start);
      }
      return best;
    });
  } finally {
    await tab.close();
  }
};

test("a page that redraws 300 nodes styles them with the shipped v2.css in at most the measured multiple of the plain sheet's time", async () => {
  // three passes, each the plain sheet and then the shipped one; the median ratio of a pass counts
  const passes: { plain: number; shipped: number }[] = [];
  for (let pass = 0; pass < 3; pass++) passes.push({ plain: await styleTime(plain), shipped: await styleTime(shipped) });
  const ratios = passes.map((pass) => pass.shipped / pass.plain);
  const ratio = [...ratios].sort((a, b) => a - b)[1]!;
  console.log(
    `island-css cost ${browserName}: ${passes.map((pass) => `plain ${pass.plain.toFixed(1)} ms, shipped ${pass.shipped.toFixed(1)} ms`).join("; ")}; ratios ${ratios.map((r) => r.toFixed(2)).join(" / ")} (limit ${limit}; ${cpus()[0]?.model ?? "unknown CPU"})`,
  );
  expect({ browser: browserName, ratio: Math.round(ratio * 100) / 100, within: ratio <= limit }).toMatchObject({ within: true });
}, 180_000);

const ROWS = 300;
const SINGLES = 40;
/** Milliseconds to put `SINGLES` rows one by one into a list beside `ROWS` others, the best of two batches after a warm-up. */
const insertTime = async (css: string): Promise<number> => {
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    const long = Array.from({ length: ROWS }, (_, i) => appRow(i)).join("");
    await tab.setContent(
      page(
        css,
        `<div class="k2-ws" data-k2-workspace=""><div class="k2-ws-main"><div class="k2-split">` +
          `<section class="k2-pane"><div class="k2-scroll">${section(0)}<solid-island><div class="k2-list">${long}</div></solid-island></div></section>` +
          `<div class="k2-seam"></div>` +
          `<section class="k2-pane"><div class="k2-scroll"><solid-island><div class="k2-list" id="filled"></div></solid-island></div></section>` +
          `</div></div></div>`,
      ),
    );
    // settled: the insertions and the style and layout they cause are what is timed, warm-up included
    return await tab.evaluate(
      ({ row, singles }) => {
        const list = document.getElementById("filled")!;
        const template = document.createElement("template");
        template.innerHTML = row;
        // as a list that an application fills: one row, then a question about its place and look, then the next
        const fill = () => {
          list.replaceChildren();
          void document.body.offsetHeight;
          const start = performance.now();
          for (let i = 0; i < singles; i++) {
            list.append(template.content.cloneNode(true));
            void document.body.offsetHeight;
            void getComputedStyle(list.lastElementChild!).color;
          }
          return performance.now() - start;
        };
        fill();
        return Math.min(fill(), fill());
      },
      { row: appRow(0), singles: SINGLES },
    );
  } finally {
    await tab.close();
  }
};

test("a page that takes in rows one by one styles them with the shipped v2.css in at most the measured multiple of the plain sheet's time", async () => {
  const passes: { plain: number; shipped: number }[] = [];
  for (let pass = 0; pass < 3; pass++) passes.push({ plain: await insertTime(plain), shipped: await insertTime(shipped) });
  const ratios = passes.map((pass) => pass.shipped / pass.plain);
  const ratio = [...ratios].sort((a, b) => a - b)[1]!;
  console.log(
    `island-css single insertions ${browserName}: ${passes.map((pass) => `plain ${pass.plain.toFixed(1)} ms, shipped ${pass.shipped.toFixed(1)} ms`).join("; ")}; ratios ${ratios.map((r) => r.toFixed(2)).join(" / ")} (limit ${insertLimit}; ${cpus()[0]?.model ?? "unknown CPU"})`,
  );
  expect({ browser: browserName, ratio: Math.round(ratio * 100) / 100, within: ratio <= insertLimit }).toMatchObject({ within: true });
}, 180_000);

// Something that comes or goes beside an element must not cost the look of everything in it. A sheet can do that: a browser
// styles an element whose place a selector has asked again, with all it holds, when its place changes. For #7048 the rule
// that keeps WebKit up to date (`placeMarks`) first asked every element, and a menu beside an app with 1000 rows took a
// second in WebKit; then it asked the elements it names, and a notice above a table with 1000 rows took 0.7 s. So this
// puts something before and behind each element that the rule names, with 250 rows in it, and takes it away again. The
// same page with the model's form, which has no such rule, is the measure.
const model = transparentIslands(plain, v2Parts());
const NAMES = [
  ...new Set(
    placeMarks(shipped)
      .match(/>[^>]+(?=,:not|\{)/g)
      ?.map((name) => name.slice(1)),
  ),
];
const rowsOf = (count: number) => Array.from({ length: count }, (_, i) => appRow(i)).join("");
type Beside = { name: string; html: string; beside: string };
/** Milliseconds for each case: its first style, and the slowest of the four changes beside an element, each at its best. */
const besideTimes = async (css: string, width: number, cases: Beside[]) => {
  const tab = await browser.newPage({ viewport: { width, height: 900 } });
  try {
    await tab.setContent(page(css, ""));
    // settled: the changes and the style and layout they cause are what is timed
    return await tab.evaluate((cases) => {
      const time = (change: () => void) => {
        void document.body.offsetHeight;
        const start = performance.now();
        change();
        void document.body.offsetHeight;
        void getComputedStyle(document.body.firstElementChild!).color;
        return performance.now() - start;
      };
      return cases.map(({ html, beside }) => {
        const template = document.createElement("template");
        template.innerHTML = `<div>${html}</div>`;
        // the parser takes no row outside a table and no button in a button: such an element is made here
        for (const stand of template.content.querySelectorAll<HTMLElement>("[data-as]")) {
          const made = document.createElement(stand.dataset.as!);
          for (const { name, value } of stand.attributes) if (name !== "data-as") made.setAttribute(name, value);
          made.append(...stand.childNodes);
          stand.replaceWith(made);
        }
        const whole = time(() => document.body.replaceChildren(template.content));
        const element = document.querySelector(beside)!;
        const added = document.createElement("div");
        const changes = [() => element.before(added), () => added.remove(), () => element.after(added), () => added.remove()];
        const passes = Array.from({ length: 3 }, () => changes.map(time));
        return { whole, beside: changes.map((_, change) => Math.min(...passes.map((pass) => pass[change]!))) };
      });
    }, cases);
  } finally {
    await tab.close();
  }
};
/**
 * The cases that cost clearly more than with the model's form: a quarter of what the whole costs. A machine that is busy
 * for a moment slows a few cases of one sheet; a cost of the sheet is there each time, so only what is dearer in three
 * rounds counts.
 */
const dearer = async (width: number, cases: Beside[]) => {
  let slow: { name: string; whole: number; model: number[]; shipped: number[] }[] = [];
  for (let round = 0, left = cases; round < 3 && left.length; round++) {
    const before = await besideTimes(model, width, left);
    const now = await besideTimes(shipped, width, left);
    slow = left.flatMap(({ name }, at) => {
      const [was, is] = [before[at]!, now[at]!];
      if (is.beside.every((ms, change) => ms <= was.beside[change]! + Math.min(was.whole, is.whole) / 4)) return [];
      return [{ name, whole: is.whole, model: was.beside, shipped: is.beside }];
    });
    const most = (times: typeof now) => Math.max(...times.flatMap((each) => each.beside)).toFixed(1);
    console.log(
      `island-css beside ${browserName}, ${width} px, ${left.length} cases: at most ${most(now)} ms, model ${most(before)} ms, dearer ${slow.length}`,
    );
    left = left.filter(({ name }) => slow.some((each) => each.name === name));
  }
  return slow;
};

test.each([0, 1, 2, 3])(
  "something that comes and goes beside a full element that the last rule names costs what it did (part %d of 0 to 3)",
  async (part) => {
    expect(NAMES.length).toBeGreaterThan(40);
    const cases = NAMES.filter((_, at) => at % 4 === part).flatMap((name) => {
      const [, tag = "div", rest = ""] = /^([a-z][\w-]*)?(.*)$/.exec(name)!;
      const attribute = rest.startsWith(".") ? `class="${rest.slice(1)}"` : rest.slice(1, -1);
      const element = `<div data-as="${tag}" ${attribute} id="at">${rowsOf(250)}</div>`;
      return [
        { name, html: element, beside: "#at" },
        { name: `${name} in an island`, html: `<solid-island>${element}</solid-island>`, beside: "#at" },
        { name: `an island with ${name}`, html: `<solid-island id="island">${element}</solid-island>`, beside: "#island" },
      ];
    });
    expect(await dearer(1440, cases)).toEqual([]);
  },
  120_000,
);

test.each([1440, 390])(
  "at %d px, a notice above a long table and a menu beside an app cost what they did",
  async (width) => {
    const cells = '<td><span class="k2-cell">Zelle</span></td>'.repeat(4);
    const table = `<div class="k2-table-scroll" data-k2-part="Table" id="table"><table class="k2-table"><tbody>${`<tr>${cells}</tr>`.repeat(1000)}</tbody></table></div>`;
    const app = (scroll: string) =>
      `<div class="k2-ws" data-k2-workspace="" id="app"><div class="k2-ws-main"><div class="k2-split"><section class="k2-pane">` +
      `<div class="k2-slot" data-slot="status"><div class="k2-bar"></div></div><div class="k2-scroll">${scroll}</div></section></div></div></div>`;
    const cases = [
      { name: "a table", html: app(table), beside: "#table" },
      { name: "a table in an island", html: app(`<solid-island id="island">${table}</solid-island>`), beside: "#island" },
      { name: "an app", html: app(rowsOf(ROWS)), beside: "#app" },
      { name: "an app in an island", html: `<solid-island id="island">${app(rowsOf(ROWS))}</solid-island>`, beside: "#island" },
    ];
    expect(await dearer(width, cases)).toEqual([]);
  },
  120_000,
);

// In Chromium the marks would make each change restyle everything beside it, and it needs none (`placeMarks`).
test("only WebKit reads the marks", async () => {
  const tab = await browser.newPage();
  try {
    const [, property, value] = /^@supports \(([\w-]+):(\w+)\)/.exec(placeMarks(shipped))!;
    const reads = await tab.evaluate(([property, value]) => CSS.supports(property!, value!), [property, value]);
    expect(reads).toBe(browserName === "webkit");
  } finally {
    await tab.close();
  }
}, 60_000);

// A list of whole selectors drops the whole rule when one of them does not parse, where `:is()` forgave it: the
// shipped sheet keeps every rule the plain one has.
test("the browser keeps every rule of the shipped sheet that it keeps of the plain one", async () => {
  const count = async (css: string) => {
    const tab = await browser.newPage();
    try {
      await tab.setContent(page(css, ""));
      return await tab.evaluate(() => {
        let rules = 0;
        const walk = (list: CSSRuleList) => {
          for (const rule of list) {
            if (rule instanceof CSSStyleRule) rules++;
            if ("cssRules" in rule && !(rule instanceof CSSKeyframesRule)) walk((rule as CSSGroupingRule).cssRules);
          }
        };
        walk(document.styleSheets[0]!.cssRules);
        return rules;
      });
    } finally {
      await tab.close();
    }
  };
  const kept = await count(plain);
  expect(kept).toBeGreaterThan(500);
  // and the rule that keeps WebKit up to date (`placeMarks`)
  expect(await count(shipped)).toBe(kept + 1);
}, 60_000);
