import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type Rule } from "postcss";
import selectorParser from "postcss-selector-parser";
import { listedClasses } from "../../test/listed-classes";
import { rowQuestions } from "../../test/row-questions";
import { splitTopLevel } from "../styles/css-contract-test-helpers";
import { bottomBars } from "./selection-pin";
import { heights, radii, textEdge, typeRoles } from "./tokens";

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const root = postcss.parse(css);

/** The declarations of the rule whose selector is exactly `selector`, outside any at-rule unless `media` names one. */
const declarations = (selector: string, media?: string): Map<string, string> => {
  const found = new Map<string, string>();
  root.walkRules((rule) => {
    const parent = rule.parent?.type === "atrule" ? (rule.parent as postcss.AtRule).params : undefined;
    if (rule.selector !== selector || parent !== media) return;
    rule.walkDecls((declaration) => {
      found.set(declaration.prop, declaration.value);
    });
  });
  return found;
};

const scope = declarations(".k2-ui");
const phone = declarations(".k2-ui", "not all and (min-width: 1024px)");

test("every hover style asks for a pointer that hovers, so a tap leaves none behind", () => {
  // A touch browser keeps `:hover` on the part it tapped last (#5072). One query answers for the class: what shows only
  // under the pointer stands in it, what must show without one in its exact opposite, so no device falls between.
  const hovers = "(hover: hover) and (pointer: fine)";
  const styles = (file: string) => postcss.parse(readFileSync(resolve(import.meta.dir, "../styles", file), "utf8"));
  const sheets = {
    "v2.css": root,
    // the other sheets a v2 page shows: its charts, its time calendar, and the shared navigation in Cloud's phone menu
    "chart.css": styles("chart.css"),
    "time-calendar.css": styles("../v2/time-calendar/time-calendar.css"),
    "index.css (navigation)": styles("index.css"),
  };
  const open: string[] = [];
  let checked = 0;
  for (const [name, sheet] of Object.entries(sheets)) {
    const queries = (node: postcss.Node): string[] => {
      const at = node.parent as postcss.AtRule | undefined;
      return at ? [...(at.type === "atrule" && at.name === "media" ? [at.params] : []), ...queries(at as postcss.Node)] : [];
    };
    sheet.walkRules((rule) => {
      if (!rule.selector.includes(":hover")) return;
      if (name.startsWith("index.css") && !rule.selector.includes(".k2b-navigation__")) return;
      checked += 1;
      if (!queries(rule).includes(hovers)) open.push(`${name}:${rule.source?.start?.line} ${rule.selector}`);
    });
    if (name === "v2.css")
      sheet.walkAtRules("media", (rule) => {
        if (rule.params.includes("hover: hover") && rule.params !== hovers && rule.params !== `not all and ${hovers}`)
          open.push(`${name}:${rule.source?.start?.line} @media ${rule.params}`);
      });
  }
  expect(open).toEqual([]);
  expect(checked).toBeGreaterThan(100);
});

test("the type roles in v2.css are the roles in tokens.ts", () => {
  for (const [role, { size, lineHeight, weight }] of Object.entries(typeRoles))
    expect(scope.get(`--k2-t-${role}`)).toBe(`${weight} ${size}px/${lineHeight}px var(--k2-font)`);
});

test("the phone is one query, `not all and (min-width: 1024px)`, so a fractional width at zoom has no gap", () => {
  // `max-width: 1023px` leaves 1023.5 px between the phone and the wide screen: rules of both sides would miss it
  const media: string[] = [];
  root.walkAtRules("media", (rule) => {
    media.push(rule.params);
  });
  // A host's bar (Cloud's phone bar) shows under 64rem, which a browser font other than 16 px moves away from 1024px.
  // The rules that hand a part to that bar, or keep it where no such bar shows, use its edge: a query and its complement.
  const edges = ["not all and (min-width: 1024px)", "not all and (min-width: 64rem)", "(min-width: 64rem)"];
  expect(media.filter((params) => /width/.test(params))).toEqual(media.filter((params) => edges.includes(params)));
  expect(media.filter((params) => /max-width/.test(params))).toEqual([]);
});

test("the text edge is 20 px, 16 px below 1024 px, and 24 px further in after an icon", () => {
  expect(scope.get("--k2-edge")).toBe(`${textEdge.wide}px`);
  expect(phone.get("--k2-edge")).toBe(`${textEdge.phone}px`);
  expect(scope.get("--k2-edge-icon")).toBe(`calc(var(--k2-edge) + ${textEdge.afterIcon}px)`);
  // besides the edge the phone changes only the size of the floating bars and of their controls
  expect([...phone.keys()].sort()).toEqual(["--k2-bars-control", "--k2-bars-height", "--k2-edge"]);
});

test("there is one hairline of 1 px, and the radii and heights are the tokens", () => {
  expect(scope.get("--k2-hairline")).toBe("1px solid var(--k2-line)");
  expect(scope.get("--k2-r-mark")).toBe(`${radii.mark}px`);
  expect(scope.get("--k2-r-control")).toBe(`${radii.control}px`);
  expect(scope.get("--k2-r-overlay")).toBe(`${radii.overlay}px`);
  expect(scope.get("--k2-r-round")).toBe(`${radii.round}px`);
  expect(scope.get("--k2-r-card")).toBe(`${radii.card}px`);
  const names: Record<keyof typeof heights, string> = {
    head: "head",
    status: "status",
    tabs: "tabs",
    bar: "bar",
    columns: "columns",
    row: "row",
    rowMark: "row-mark",
    row2: "row2",
    row3: "row3",
    dense: "dense",
    control: "control",
    controlSmall: "control-small",
  };
  for (const [key, name] of Object.entries(names)) expect(scope.get(`--k2-h-${name}`)).toBe(`${heights[key as keyof typeof heights]}px`);
});

test("dark mode redefines only colours and shadows, never a measure", () => {
  const dark = declarations(
    '.dark .k2-ui:not([data-theme="light"], [data-theme="light"] .k2-ui),\n  .k2-ui.dark,\n  .k2-ui[data-theme="dark"]',
    "screen",
  );
  expect(dark.size).toBeGreaterThan(20);
  for (const [property, value] of dark) {
    expect(property.startsWith("--k2-")).toBe(true);
    // a literal colour or shadow, or one mixed from the app's accent
    expect(/^(?:#[0-9a-f]{6}|rgb\(|0 |color-mix\()/.test(value)).toBe(true);
  }
  // Every colour the dark theme sets exists in light first.
  for (const property of dark.keys()) expect(scope.has(property)).toBe(true);
});

// Paper is light (`Pane print`): every rule of the dark theme stands under `@media screen`, so a dark page prints with
// the one set of light values, its app colour and its marks included.
test("the dark theme is for the screen only", () => {
  const offScreen: string[] = [];
  root.walkRules((rule) => {
    if (!/\.dark\b|data-theme="dark"/.test(rule.selector)) return;
    const media = rule.parent?.type === "atrule" ? (rule.parent as postcss.AtRule).params : undefined;
    if (media !== "screen") offScreen.push(rule.selector.split("\n")[0]!);
  });
  expect(offScreen).toEqual([]);
});

type SelectorNode = selectorParser.Node;

// Chromium groups the descendants affected by :has() across the sheet. A rule for a record header alone can
// make a change to one subject line invalidate every avatar in a virtual list. Check the selectors, not a timer.
test("a :has() on an ancestor never targets every row lead, avatar or icon", () => {
  const targets = new Set(["k2-row-lead", "k2-av", "k2-icon"]);
  const subjectStart = (nodes: readonly SelectorNode[]) => nodes.findLastIndex((node) => node.type === "combinator") + 1;
  const inSubject = (node: SelectorNode): boolean => {
    if (node.type === "class") return targets.has(node.value);
    if (node.type !== "pseudo" || (node.value !== ":is" && node.value !== ":where")) return false;
    return node.nodes.some((part) => part.nodes.slice(subjectStart(part.nodes)).some(inSubject));
  };
  const problems: string[] = [];
  root.walkRules((rule) => {
    if (!rule.selector.includes(":has(")) return;
    for (const selector of selectorParser().astSync(rule.selector).nodes) {
      const start = subjectStart(selector.nodes);
      if (!selector.nodes.slice(start).some(inSubject)) continue;
      if (selector.nodes.slice(0, start).some((node) => node.toString().includes(":has("))) problems.push(selector.toString().trim());
    }
  });
  expect(problems).toEqual([]);
});

// The other way round: a list, a section or a row finds out something about its rows and hands the answer down. A rule
// that asks and then names a row or its part restyled every row of a list whenever one came or went (#7758).
test("no list and no row asks with :has() and then names its rows or their parts", () => {
  // a split on the phone asks for a fixed foot and then counts the rows that stand alone in a pane (left over from #7758)
  const known = rowQuestions(root).filter(
    (question) => question.includes(".k2-split > .k2-pane") && question.includes("[data-foot-fixed]"),
  );
  expect(rowQuestions(root).filter((question) => !known.includes(question))).toEqual([]);
  expect(known.length).toBeLessThanOrEqual(1);
});

test("the guard for questions about rows finds each form and leaves what the list hands down", () => {
  const found = (selector: string) => rowQuestions(postcss.parse(`${selector} {}`));
  for (const selector of [
    ".k2-ui .k2-list:has(> .k2-row[data-selected]) > .k2-row[data-select]",
    ".k2-ui .k2-row:not([data-lead]):not(.k2-list:has(> .k2-row[data-lead]) > .k2-row)",
    ".k2-ui :is(.k2-list, .k2-sec):has(> .k2-row[data-mark]) > .k2-row[data-avatar]",
    ".k2-ui .k2-list:where(:not(:has(.k2-tick))) .k2-btn",
    ".k2-ui :where(.k2-group:has(.k2-row)) :is(.k2-x, .k2-row-title)",
    ".k2-ui .k2-row[data-select-row]:has(> .k2-row-l1 a) > .k2-row-l2",
    ".k2-ui .k2-row:not(:hover, :has([aria-expanded])) > .k2-row-end",
    ".k2-ui .k2-pane:has(.k2-tick) .k2-row",
    ".k2-ui [data-x]:has(a) > .k2-row-end::after",
    ".k2-ui .k2-x:has(> .k2-row) + .k2-row",
    ".k2-ui .k2-pane:has(> .k2-scroll > .k2-selbar) > .k2-scroll",
    "@media print { .k2-ui .k2-list:has(a) > * {} } .k2-y",
  ])
    expect(found(selector)).toHaveLength(1);
  expect(found(".k2-list:has(a) > .k2-row")[0]).toContain("set a custom property there");
  for (const selector of [
    ".k2-ui .k2-list:has(> .k2-row[data-lead])",
    ".k2-ui .k2-pane > .k2-list:not(:has(> .k2-row))::after",
    ".k2-ui .k2-list > .k2-row:has(> .k2-row-marks > .k2-chip)",
    ".k2-ui .k2-sec:has(> .k2-row[data-lead]) > .k2-sec-link",
    ".k2-ui .k2-virtual-item:has(> .k2-row[data-yours]) + .k2-virtual-item > .k2-row",
    ".k2-ui .k2-pane > .k2-scroll:has(> .k2-selbar)",
  ])
    expect(found(selector)).toEqual([]);
});

// A row that is counted among the others (`:nth-last-child()`) makes Chromium work out the styles of all of them again
// whenever one comes or goes, and in a window rows do so at every scroll step (#7645). The browser asks from left to right,
// so what leaves the rows of a window out must stand before the count. `:last-child` and `:first-child` cost nothing here.
test("no rule counts the rows of a window, so a scroll step styles only the rows that come", () => {
  const counted: string[] = [];
  const problems: string[] = [];
  root.walkRules((rule) => {
    if (!rule.selector.includes(":nth-")) return;
    for (const selector of selectorParser().astSync(rule.selector).nodes) {
      let compound: SelectorNode[] = [];
      for (const node of selector.nodes) {
        if (node.type === "combinator") compound = [];
        else compound.push(node);
        if (node.type !== "pseudo" || !node.value.startsWith(":nth-")) continue;
        const before = compound.slice(0, -1).map(String);
        if (!before.some((part) => /^\s*(tr|\.k2-virtual-item)$/.test(part))) continue;
        counted.push(selector.toString().trim());
        // loading rows take the place of the window's rows and do not scroll
        const leftOut = before.some(
          (part) => part === "[data-loading]" || (part.startsWith(":not(") && part.includes("[data-virtual-index]")),
        );
        if (!leftOut) problems.push(selector.toString().trim());
      }
    }
  });
  expect(counted.length).toBeGreaterThan(0);
  expect(problems).toEqual([]);
});

// A browser files a rule under a class of its last part and tries it only on elements with that class. It cannot do so
// for a list in `:is()` and tries the rule on every element: 169 such selectors made a scroll step of a long table 7 %
// longer (#6986). Lists whose members weigh differently, name a tag or `[popover]`, or hold a path stay: written out,
// they would weigh or match something else.
test("no selector ends in an :is() of classes that weigh the same: it names each in a selector of its own", () => {
  expect(listedClasses(root)).toEqual([]);
});

test("the guard for class lists names each one and the way to write it, and leaves the lists that must stay", () => {
  const found = (selector: string) => listedClasses(postcss.parse(`${selector} {}`));
  expect(found(".k2-ui :is(.k2-a, .k2-b)")).toEqual(["line 1: .k2-ui :is(.k2-a, .k2-b) → write .k2-ui .k2-a, .k2-ui .k2-b"]);
  for (const [selector, written] of [
    [":is(.k2-a, .k2-b)", ".k2-a, .k2-b"],
    [".k2-ui .k2-x, .k2-ui > :IS( .k2-a,\n .k2-b )::before", ".k2-ui > .k2-a::before, .k2-ui > .k2-b::before"],
    [".k2-ui :is(.k2-a, /* and */ .k2-b):not(.k2-c, .k2-d)", ".k2-ui .k2-a:not(.k2-c, .k2-d), .k2-ui .k2-b:not(.k2-c, .k2-d)"],
    [".k2-ui :is(.k2-a, .k2-b) + :is(.k2-c, .k2-d)", ".k2-ui :is(.k2-a, .k2-b) + .k2-c, .k2-ui :is(.k2-a, .k2-b) + .k2-d"],
    [".k2-ui :is(.k2-a:where(#x), .k2-b)", ".k2-ui .k2-a:where(#x), .k2-ui .k2-b"],
    [".k2-ui :is(.k2-a:not(.k2-c), .k2-b[data-x], .k2-c:hover)", ".k2-ui .k2-a:not(.k2-c), .k2-ui .k2-b[data-x], .k2-ui .k2-c:hover"],
    [".k2-ui :is(.k2-a:nth-child(2n), .k2-b:is(.k2-c, i))", ".k2-ui .k2-a:nth-child(2n), .k2-ui .k2-b:is(.k2-c, i)"],
  ] as const)
    expect(found(selector).map((each) => each.split(" → write ")[1])).toEqual([written]);
  expect(listedClasses(postcss.parse("@media print { .k2-ui { :is(.k2-a, .k2-b) {} } }"))).toHaveLength(1);
  for (const selector of [
    ".k2-ui .k2-a, .k2-ui .k2-b",
    ".k2-ui :is(.k2-a)",
    ".k2-ui :is(.k2-a, .k2-b) > .k2-c",
    ".k2-ui .k2-c:is(.k2-a, .k2-b)",
    ".k2-ui :where(.k2-a, .k2-b)",
    ".k2-ui :is(.k2-a, .k2-b[data-x])",
    ".k2-ui :is(.k2-a:nth-child(1 of .k2-c), .k2-b:hover)",
    ".k2-ui :is(.k2-a, [popover])",
    ".k2-ui :is(.k2-a, button)",
    ".k2-ui :is(.k2-a, .k2-c > .k2-b)",
  ])
    expect(found(selector)).toEqual([]);
});

/**
 * What keeps one selector out of v2's namespace: it must stand below `.k2-ui`, its classes are `k2-` classes, and a
 * tag or `*` only stands inside a primitive (`.k2-table th`, `.k2-prose :where(ul)`), never alone below the root, where
 * it would restyle markup that is not v2's. A sibling (`+`, `~`) of a primitive stands beside it, not inside it; it is
 * inside only what holds both (`.k2-sh > .k2-stile + h3`). The arguments of a pseudo-class are selectors of their own:
 * they start where the pseudo-class stands and leak nothing after it.
 */
const namespaceProblems = (selectorText: string): string[] => {
  const problems: string[] = [];
  const check = (nodes: readonly SelectorNode[], start: boolean): { scoped: boolean } => {
    // `inside`: an ancestor compound is a primitive; `here`: the current compound is one
    let inside = start;
    let here = false;
    let scoped = false;
    for (const node of nodes) {
      if (node.type === "combinator") {
        if (node.value === "+" || node.value === "~") here = false;
        else {
          inside ||= here;
          here = false;
        }
      }
      if (node.type === "class") {
        if (node.value === "k2-ui") scoped = true;
        else if (node.value.startsWith("k2-")) here = true;
        else if (node.value !== "dark") problems.push(`class .${node.value} in ${selectorText}`);
      }
      if ((node.type === "tag" || node.type === "universal") && !inside && !here)
        problems.push(`${node.toString().trim()} in ${selectorText}`);
      if (node.type === "pseudo") {
        if (node.value === ":root") problems.push(`:root in ${selectorText}`);
        for (const argument of node.nodes) if (argument.type === "selector") check(argument.nodes, inside || here);
      }
    }
    return { scoped };
  };
  selectorParser((selectors) => {
    selectors.each((selector) => {
      if (!check(selector.nodes, false).scoped) problems.push(`${selector.toString().trim()} is not below .k2-ui`);
    });
  }).processSync(selectorText);
  return problems;
};

test("the namespace guard catches a tag beside a primitive and a tag after a pseudo-class argument", () => {
  expect(namespaceProblems(".k2-ui .k2-table th")).toEqual([]);
  expect(namespaceProblems(".k2-ui .k2-sh > .k2-stile + h3")).toEqual([]);
  expect(namespaceProblems(".k2-ui :where(.k2-table td, .k2-prose ul)")).toEqual([]);
  expect(namespaceProblems(".k2-ui .k2-table + p")).toEqual(["p in .k2-ui .k2-table + p"]);
  expect(namespaceProblems(".k2-ui :not(.k2-x) p")).toEqual(["p in .k2-ui :not(.k2-x) p"]);
});

// The positioning of the behaviour layer writes these on an open popup (and `--keyboard-inset`, the height of an open
// on-screen keyboard, on the toast region, so a toast stays above the keyboard); the page or the platform sets the one
// colour of its app, and the platform may set its readable ink; core's tree writes the level of each item
// (`--tree-level`). v2.css may read them, never define them.
// the ui-sdk core writes the colour of a colour picker and the gradients of its surface and slider on their parts, and
// the share of a star a rating covers (`--rating-fill`, 0 to 1) on each star
// the head's fold writes the least of a quiet toolbar in its row on the bar (`--k2-quiet-least`, bar-fold.ts)
// a ProgressTray writes its height on its workspace (`--k2-stack-tray`), so a toast stands above it on the phone; a
// toast region writes its height on the page's root (`--k2-stack-toasts`), so the tray leaves it room above itself; the
// tray writes what of its pane stands above the part of the window on screen (`--k2-tray-panned`), and core writes that
// part's height on the toast region with the keyboard's inset (`--visual-viewport-height`)
// a toast region writes how far its toasts rise above the bars at the bottom of a column on a wide screen on its
// workspace (`--k2-stack-column`, tray-stack.ts); a pinned SelectionBar writes the room it takes there
// (`--k2-stack-selbar`, selection-pin.ts)
// the PDF pages of the Lightbox write CSS pixels per point on each page (`--total-scale-factor`, the name the layer's
// size reads, pdf-engine.ts); pdf.js writes the least font size on its text layer and each span's height, width and
// turn on the span (lightbox-pdf.tsx)
// core's slider writes the thumb's percent on its fill (`--slider-indicator-size`); `Slider` writes where 0 lies on a
// range on both sides of it (`--k2-slider-zero`)
const foreignVariables = new Set([
  "--total-scale-factor",
  "--min-font-size",
  "--font-height",
  "--scale-x",
  "--rotate",
  "--k2-bars-tall", // the height a floating bar really has, measured into its pane and workspace (bars-count.tsx)
  "--k2-stack-column",
  "--k2-stack-menu", // an open phone menu lifts the toast region above its sheet (tray-stack.ts)
  "--k2-stack-selbar", // the room a SelectionBar fixed to the window takes at the lower edge (selection-pin.ts)
  "--k2-stack-rail", // the document toast and upload rail, when a workspace shares a page with it
  "--k2-stack-tray",
  "--k2-stack-toasts",
  "--k2-tray-panned",
  "--visual-viewport-height",
  "--anchor-width",
  "--available-height",
  "--keyboard-inset",
  "--k2-app",
  "--k2-app-ink",
  "--k2-amount-in",
  "--k2-amount-out",
  "--color-picker-color",
  "--color-area-background",
  "--color-slider-background",
  "--tree-level",
  "--rating-fill",
  "--k2-quiet-least",
  "--k2-cell-height", // watchCell writes the row height, text inset and measured draft height on the editor layer.
  "--k2-cell-inset",
  "--k2-edit-height",
  "--slider-indicator-size",
  "--k2-slider-zero",
  "--k2-table-least", // the widths of the columns, which a table writes in its style (table-distribution.ts)
  "--k2-table-own",
  "--k2-table-group-at", // how far down its table a group's heading and the next one stand (table-room.ts)
  "--k2-table-group-next",
  "--k2-grip-show",
  "--k2-grip-line", // how far a dragged line reaches down the table (table-columns.tsx)
  "--k2-filters-h", // the height of a list's search and of its scroll area, which the search stays in (filter-hold.ts)
  "--k2-filters-view",
  "--k2-typed", // how many characters a person has typed beside the chips (select-search-field.tsx)
]);

// The one exception: the shared scrollbar is drawn for every scroller in the scope, foreign markup included, between
// the markers that scripts/checks/scrollbars.ts reads too.
const scrollbarRule = [css.indexOf("scrollbars: central rule begin"), css.indexOf("scrollbars: central rule end")] as const;

test("v2.css stays in its namespace below .k2-ui, beside v1", () => {
  const problems: string[] = [];
  /** The print rules of the page itself, after its mark: all else hides, the way to the printing pane opens. */
  const pageRules = new Set(["body :not([data-k2-print-path], [data-print-region], [data-print-region] *)", "[data-k2-print-path]"]);
  root.walkDecls((declaration) => {
    if (declaration.prop.startsWith("--") && !declaration.prop.startsWith("--k2-")) problems.push(`custom property ${declaration.prop}`);
    for (const match of declaration.value.matchAll(/var\(\s*(--[\w-]+)/g))
      if (!match[1]!.startsWith("--k2-") && !foreignVariables.has(match[1]!)) problems.push(`${declaration.prop} reads ${match[1]}`);
  });
  root.walkRules((rule: Rule) => {
    // the steps of a keyframes rule are no selectors
    if (rule.parent?.type === "atrule" && /keyframes$/.test((rule.parent as postcss.AtRule).name)) return;
    const at = rule.source?.start?.offset ?? -1;
    if (at > scrollbarRule[0] && at < scrollbarRule[1]) return;
    // On paper a printing `Pane` marks the page (`html[data-k2-print]`) and its way to it, so its print rules start
    // there. What follows the mark stands below `.k2-ui`, except the two rules of the page itself, which hide all
    // else and open the way: they name only the marks.
    if (rule.parent?.type === "atrule" && (rule.parent as postcss.AtRule).params === "print") {
      for (const selector of rule.selectors) {
        const rest = selector.replace(/^html\[data-k2-print\]\s+/, "");
        if (rest !== selector && pageRules.has(rest)) continue;
        problems.push(...namespaceProblems(rest));
      }
      return;
    }
    // In a donut scope (`@scope (root) to (limit)`) a rule names its root as `:scope`: it stands where its root stands.
    let scope: postcss.Node | undefined = rule.parent;
    while (scope && !(scope instanceof postcss.AtRule && scope.name === "scope")) scope = scope.parent;
    if (scope instanceof postcss.AtRule) {
      const params = scope.params;
      let depth = 0;
      let end = 0;
      for (let index = 0; index < params.length; index++) {
        if (params[index] === "(") depth += 1;
        if (params[index] === ")" && --depth === 0) {
          end = index;
          break;
        }
      }
      for (const root of splitTopLevel(params.slice(params.indexOf("(") + 1, end), ","))
        for (const selector of rule.selectors) problems.push(...namespaceProblems(selector.replace(":scope", root.trim())));
      return;
    }
    problems.push(...namespaceProblems(rule.selector));
  });
  expect(problems).toEqual([]);
});

// A person who asks for less motion gets none that runs over time: every animation and transition of v2.css has a rule
// in `@media (prefers-reduced-motion: reduce)` that stops it. An animation on a scroll timeline follows the person's own
// scroll and is no motion of its own. (Core's sheet moves are pinned in menus and overlays browser tests.)
test("every animation and transition in v2.css stops under prefers-reduced-motion", () => {
  const reduced = (rule: postcss.Rule): boolean => {
    const parent = rule.parent;
    if (parent?.type !== "atrule") return false;
    return (parent as postcss.AtRule).params.includes("prefers-reduced-motion: reduce");
  };
  // The chain of classes and tags a selector names, without its attributes and simple pseudo-classes: a stop for
  // `.a > .b` also stops `.a[data-x] > .b:first-child`, so a rule is stopped when its chain ends in a stop's chain.
  const chain = (selector: string) =>
    selector
      .replace(/^\.k2-ui\s+/, "")
      .replace(/\[[^\]]*\]/g, "")
      .replace(/:[a-z-]+(?!\()/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const stops: { chain: string; prop: string }[] = [];
  root.walkRules((rule) => {
    if (!reduced(rule)) return;
    // `.k2-ui :is(a, b)` stops both a and b
    const parts = rule.selectors.flatMap((selector) => {
      const inner = selector.match(/^\.k2-ui :is\((.*)\)$/)?.[1];
      return inner ? inner.split(/,\s*(?![^()]*\))/) : [selector];
    });
    rule.walkDecls((declaration) => {
      if (declaration.value.startsWith("none")) for (const part of parts) stops.push({ chain: chain(part), prop: declaration.prop });
    });
  });
  const running: string[] = [];
  root.walkRules((rule) => {
    if (reduced(rule) || (rule.parent?.type === "atrule" && (rule.parent as postcss.AtRule).name === "keyframes")) return;
    // a timeline with a name (`--k2-table`) is one of a scroll area too
    const onScroll = rule.nodes.some(
      (node) => node.type === "decl" && node.prop === "animation-timeline" && /scroll\(|view\(|^--/.test(node.value),
    );
    rule.walkDecls((declaration) => {
      if (!["animation", "transition"].includes(declaration.prop) || declaration.value === "none") return;
      if (declaration.prop === "animation" && onScroll) return;
      const covered = rule.selectors.every((selector) =>
        stops.some((stop) => stop.prop === declaration.prop && chain(selector).endsWith(stop.chain)),
      );
      if (!covered) running.push(`${rule.selector} { ${declaration.prop}: ${declaration.value} }`);
    });
  });
  expect(running).toEqual([]);
});

// Without scroll timelines such an animation runs by the clock, in no time, and leaves what it moves at its far end (#7554).
test("what follows a named scroll timeline does so only where the browser knows them", () => {
  const open: string[] = [];
  root.walkDecls("animation-timeline", (declaration) => {
    if (!declaration.value.includes("--")) return;
    let at: postcss.Node | undefined = declaration.parent;
    while (at && !(at.type === "atrule" && (at as postcss.AtRule).params.includes("animation-timeline"))) at = at.parent;
    if (!at) open.push((declaration.parent as postcss.Rule).selector);
  });
  expect(open).toEqual([]);
});

// Headings that stick count from inside the padding of what scrolls, a scroll timeline from its edge (#7554).
test("a column with a padding at its top tells its tables", () => {
  const silent: string[] = [];
  root.walkRules((rule) => {
    if (!rule.selectors.some((selector) => /(^|[\s>])[^\s>]*\.k2-(scroll|table-scroll)[^\s>]*$/.test(selector))) return;
    const pads = rule.nodes.some(
      (node) => node.type === "decl" && /^padding(-top|-block|-block-start)?$/.test(node.prop) && !/^0( |$)/.test(node.value),
    );
    if (pads && !rule.nodes.some((node) => node.type === "decl" && node.prop === "--k2-table-pad")) silent.push(rule.selector);
  });
  expect(silent).toEqual([]);
});

test("every custom property v2.css reads is one it defines", () => {
  const defined = new Set<string>();
  // the look of a segmented control ships with it, from a file v1 reads too (V2_SHEET_SOURCES)
  const segment = postcss.parse(readFileSync(resolve(import.meta.dir, "../styles/segmented-tokens.css"), "utf8"));
  for (const sheet of [root, segment])
    sheet.walkDecls((declaration) => {
      if (declaration.prop.startsWith("--")) defined.add(declaration.prop);
    });
  const missing: string[] = [];
  root.walkDecls((declaration) => {
    for (const match of declaration.value.matchAll(/var\(\s*(--[\w-]+)/g))
      if (!defined.has(match[1]!) && !foreignVariables.has(match[1]!)) missing.push(match[1]!);
  });
  expect(missing).toEqual([]);
});

// A `:has()` inside a `:has()` is no selector a browser reads: it drops the whole rule without a word (#4671: the room
// the quiet bar kept for "Ansicht" went, and the grouping lay over it).
test("no :has() stands inside another :has(), which a browser drops with its whole rule", () => {
  const nested: string[] = [];
  root.walkRules((rule) => {
    selectorParser((selectors) => {
      selectors.walkPseudos((pseudo) => {
        if (pseudo.value !== ":has") return;
        let inner = false;
        pseudo.walkPseudos((child) => {
          if (child.value === ":has") inner = true;
        });
        if (inner) nested.push(rule.selector);
      });
    }).processSync(rule.selector);
  });
  expect(nested).toEqual([]);
});

test("no state has a round sign: a motif or one line of text", () => {
  expect(css).not.toMatch(/\.k2-sign\b(?!-)/);
});

test("no floating bar has colours of its own or takes the app's: the pill is the page's surface", () => {
  const bars = declarations(".k2-ui :is(.k2-selbar, .k2-scroll > .k2-unsaved, .k2-actionbar, .k2-floatbar)");
  expect([bars.get("background"), bars.get("color")]).toEqual(["var(--k2-surface)", "var(--k2-text)"]);
  const own: string[] = [];
  root.walkDecls(/^--k2-bar-/, (declaration) => void own.push(declaration.prop));
  expect(own).toEqual([]);
  // the only blue area is the number, the page's primary, never the app's colour
  expect(declarations(".k2-ui .k2-bars-count").get("background")).toBe("var(--k2-primary)");
});

test("every rule in a scope names a class, ID, attribute or tag in its subject", () => {
  // WebKit files a rule under a class, ID, attribute or tag of its subject's own compound, outside parentheses; a
  // subject such as `:scope:is(.k2-selbar, …)` names none, so WebKit tried the rule, with its scope's root and limit,
  // on every element of every page (#5621).
  const unfiled: string[] = [];
  root.walkAtRules("scope", (scope) => {
    scope.walkRules((rule) => {
      selectorParser((selectors) => {
        selectors.each((selector) => {
          const subject: string[] = [];
          for (const node of selector.nodes) {
            if (node.type === "combinator") subject.length = 0;
            else subject.push(node.type);
          }
          if (!subject.some((type) => ["class", "id", "attribute", "tag"].includes(type))) unfiled.push(String(selector).trim());
        });
      }).processSync(rule.selector);
    });
  });
  expect(unfiled).toEqual([]);
});

// The pinned bar of a selection stands above every bar at the bottom that it knows of (selection-pin.ts). A rule that
// fixes or sticks something new to a bottom has to name it there, or here with the reason why it needs no room.
test("everything v2.css fixes or sticks to a bottom is a bar the SelectionBar stands above, or says why not", () => {
  const above = bottomBars.split(", ").map((selector) => selector.match(/(\.[\w-]+|\[[\w-]+)[^ >]*$/)![1]!);
  const otherwise: Record<string, string> = {
    ".k2-drawer": "a modal layer",
    ".k2-dialog": "a modal layer",
    ".k2-search-dialog": "a modal layer",
    ".k2-backdrop": "a modal layer",
    ".k2-lightbox": "a modal layer",
    ".k2-pop": "a modal sheet",
    ".k2-toasts": "lifts itself above the bars (tray-stack.ts)",
    ".k2-pane": "a detail sheet, over the list and its bar",
    ".k2-table-edit": "the editor of a cell, over the page",
    ".k2-codefield-num": "a number beside its line",
    ".k2-codefield-popfoot": "the foot of a popover",
    ".k2-calendar-tools": "the tools of a calendar, at its top",
    ".k2-ohead-tabs": "tabs at the top",
    ".k2-signature": "a modal stage",
  };
  const unknown: string[] = [];
  root.walkRules((rule) => {
    const declared = (prop: string) =>
      rule.nodes.find((node) => node.type === "decl" && node.prop === prop) as postcss.Declaration | undefined;
    if (!["fixed", "sticky"].includes(declared("position")?.value ?? "")) return;
    if (!["bottom", "inset"].some((prop) => (declared(prop)?.value ?? "auto") !== "auto")) return;
    for (const selector of postcss.list.comma(rule.selector)) {
      // the part the rule is about: its last compound, without what it asks of others
      const subject = postcss.list.space(selector.replace(/:(has|not|is|where)\((?:[^()]|\([^()]*\))*\)/g, "")).at(-1)!;
      if (above.some((name) => subject.includes(name))) continue;
      if (Object.keys(otherwise).some((name) => new RegExp(`\\${name}(?![\\w-])`).test(subject))) continue;
      unknown.push(selector);
    }
  });
  expect(unknown).toEqual([]);
});
