import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type Rule } from "postcss";
import selectorParser from "postcss-selector-parser";
import { shippedV2Css } from "../../scripts/v2-island-css";
import { splitTopLevel } from "../styles/css-contract-test-helpers";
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
  expect(phone.size).toBe(1);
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
// workspace (`--k2-stack-column`, tray-stack.ts)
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
  "--k2-stack-column",
  "--k2-stack-menu", // an open phone menu lifts the toast region above its sheet (tray-stack.ts)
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
  "--k2-pending-rows", // Pending sets both on the grid from its items, including after a list change.
  "--k2-pending-count",
  "--slider-indicator-size",
  "--k2-slider-zero",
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
    const onScroll = rule.nodes.some(
      (node) => node.type === "decl" && node.prop === "animation-timeline" && /scroll\(|view\(/.test(node.value),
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

test("the floating bars take the primary under white ink only where the browser has @scope, never the app's colour", () => {
  // @k2b/ui's own bars, an app's floating toolbar (`k2-floatbar`)
  const list = ".k2-selbar, .k2-scroll > .k2-unsaved, .k2-actionbar, .k2-floatbar";
  // outside a scope the bar is the page's: its surface and words, so plain v2 buttons read on it (no @scope); this is
  // also the plain bar an app may choose (`k2-floatbar-plain`), which no scope of the bars' colours starts on
  const plain = declarations(`.k2-ui :is(${list})`);
  expect([plain.get("--k2-bar-bg"), plain.get("--k2-bar-ink")]).toEqual(["var(--k2-surface)", "var(--k2-text)"]);
  const scoped = list.replace(".k2-floatbar", ".k2-floatbar:not(.k2-floatbar-plain)");
  // the scope's root by each bar's class (see the test below)
  const scopeRoot =
    ":scope.k2-selbar.k2-selbar, :scope.k2-unsaved.k2-unsaved, :scope.k2-actionbar.k2-actionbar, :scope.k2-floatbar.k2-floatbar";
  // in the bars' scope one surface and one ink for light and dark: the page's primary under white
  const inScope: string[] = [];
  root.walkAtRules("scope", (scope) => {
    if (!scope.params.startsWith(`(.k2-ui :is(${scoped}))`)) return;
    scope.walkRules((rule) => {
      if (rule.selectors.join(", ") !== scopeRoot) return;
      rule.walkDecls(/^--k2-bar-(bg|ink)$/, (declaration) => void inScope.push(`${declaration.prop}: ${declaration.value}`));
    });
  });
  expect(inScope).toEqual(["--k2-bar-bg: var(--k2-primary)", "--k2-bar-ink: #ffffff"]);
  // the app's colour never reaches a bar's colours
  const fromApp: string[] = [];
  root.walkDecls(/^--k2-bar-/, (declaration) => {
    if (declaration.value.includes("--k2-app")) fromApp.push(declaration.value);
  });
  expect(fromApp).toEqual([]);
});

test("a scope's root rule, named by the bars' classes, matches every root of its scope as `:scope:is(…)` did", () => {
  // A root rule (`:scope.k2-selbar.k2-selbar, …`) matches a root that carries one of its branches; `:scope:is(<bars>)`
  // matched every root, since each root is one of the bars. So each root the prelude can start, also through an
  // island wrapper as shipped, must carry every simple selector of one branch in its own compound.
  const compound = (selector: selectorParser.Selector): selectorParser.Node[] => {
    const nodes: selectorParser.Node[] = [];
    for (const node of selector.nodes) {
      if (node.type === "combinator") nodes.length = 0;
      else nodes.push(node);
    }
    return nodes;
  };
  /** The subject compounds a root selector can stand for, as sets of simple selectors; an `:is()` in it opens. */
  const subjects = (selector: selectorParser.Selector): Set<string>[] => {
    let alternatives = [new Set<string>()];
    for (const node of compound(selector)) {
      if (node.type === "pseudo" && node.value === ":is")
        alternatives = alternatives.flatMap((before) =>
          node.nodes.flatMap((inner) => subjects(inner).map((after) => new Set([...before, ...after]))),
        );
      else for (const one of alternatives) one.add(String(node).trim());
    }
    return alternatives;
  };
  const checked: string[] = [];
  const unmatched: string[] = [];
  for (const sheet of [css, shippedV2Css(css)])
    postcss.parse(sheet).walkAtRules("scope", (scope) => {
      const rootRules: string[][] = [];
      scope.walkRules((rule) => {
        const branches = selectorParser().astSync(rule.selector).nodes;
        if (!branches.every((branch) => String(branch.nodes[0]).trim() === ":scope")) return;
        if (branches.some((branch) => branch.nodes.some((node) => node.type === "combinator"))) return;
        rootRules.push(...branches.map((branch) => [...new Set(branch.nodes.slice(1).map((node) => String(node).trim()))]));
      });
      if (rootRules.length === 0) return;
      const roots = splitTopLevel(scope.params.slice(scope.params.indexOf("(") + 1, scope.params.indexOf(") to (")), ",");
      for (const root of roots)
        for (const selector of selectorParser().astSync(root).nodes)
          for (const subject of subjects(selector)) {
            checked.push([...subject].join(""));
            if (!rootRules.some((branch) => branch.every((part) => subject.has(part)))) unmatched.push(String(selector).trim());
          }
    });
  expect(checked.length).toBeGreaterThan(0);
  expect(unmatched).toEqual([]);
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
