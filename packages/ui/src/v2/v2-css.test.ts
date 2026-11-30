import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss, { type Rule } from "postcss";
import selectorParser from "postcss-selector-parser";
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
const phone = declarations(".k2-ui", "not all and (min-width: 768px)");

test("the type roles in v2.css are the roles in tokens.ts", () => {
  for (const [role, { size, lineHeight, weight }] of Object.entries(typeRoles))
    expect(scope.get(`--k2-t-${role}`)).toBe(`${weight} ${size}px/${lineHeight}px var(--k2-font)`);
});

test("the phone is one query, `not all and (min-width: 768px)`, so a fractional width at zoom has no gap", () => {
  // `max-width: 767px` leaves 767.5 px between the phone and the wide screen: rules of both sides would miss it
  const media: string[] = [];
  root.walkAtRules("media", (rule) => {
    media.push(rule.params);
  });
  expect(media.filter((params) => /width/.test(params))).toEqual(media.filter((params) => params === "not all and (min-width: 768px)"));
  expect(media.filter((params) => /max-width/.test(params))).toEqual([]);
});

test("the text edge is 20 px, 16 px below 768 px, and 24 px further in after an icon", () => {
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

// A `:has()` whose argument ends in `*` or a bare `:not(…)` can be about any element, so WebKit checks it again for
// every element a page inserts (an SVG of 300 nodes, a long list): thirteen such rules of the head bar and the lead of
// a row cost more than 40 % of the shipped sheet's style time (#4561). Name the subject: a part, a class, an attribute
// that the primitive sets (`Row`'s `data-lead`, `[data-k2-part]`).
const looseHas = (selectorText: string): string[] => {
  const problems: string[] = [];
  selectorParser((selectors) => {
    selectors.walkPseudos((pseudo) => {
      if (pseudo.value !== ":has") return;
      for (const argument of pseudo.nodes) {
        let last = -1;
        argument.nodes.forEach((node, index) => {
          if (node.type === "combinator") last = index;
        });
        const subject = argument.nodes.slice(last + 1);
        const named = subject.some(
          (node) =>
            node.type === "class" ||
            node.type === "attribute" ||
            node.type === "id" ||
            (node.type === "tag" && node.value !== "*") ||
            (node.type === "pseudo" && node.value !== ":not"),
        );
        if (!named) problems.push(`${argument.toString().trim()} in ${selectorText}`);
      }
    });
  }).processSync(selectorText);
  return problems;
};

test("no :has() of v2.css asks about any element: its argument ends in a named subject", () => {
  expect(looseHas(".k2-ui .k2-row:has(> .k2-row-lead > *)")).toHaveLength(1);
  expect(looseHas(".k2-ui .k2-bar:not(:has(> .k2-bar-end > :not(.k2-input)))")).toHaveLength(1);
  expect(looseHas(".k2-ui .k2-bar:not(:has(> .k2-bar-end > [data-k2-part]:not(.k2-input)))")).toEqual([]);
  expect(looseHas(".k2-ui .k2-thumb:has(:focus-visible)")).toEqual([]);
  const problems: string[] = [];
  root.walkRules((rule: Rule) => {
    problems.push(...looseHas(rule.selector));
  });
  expect(problems).toEqual([]);
});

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
const foreignVariables = new Set([
  "--anchor-width",
  "--available-height",
  "--keyboard-inset",
  "--k2-app",
  "--k2-app-ink",
  "--color-picker-color",
  "--color-area-background",
  "--color-slider-background",
  "--tree-level",
  "--rating-fill",
]);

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
  root.walkDecls((declaration) => {
    if (declaration.prop.startsWith("--")) defined.add(declaration.prop);
  });
  const missing: string[] = [];
  root.walkDecls((declaration) => {
    for (const match of declaration.value.matchAll(/var\(\s*(--[\w-]+)/g))
      if (!defined.has(match[1]!) && !foreignVariables.has(match[1]!)) missing.push(match[1]!);
  });
  expect(missing).toEqual([]);
});

test("an empty state's sign has a tone for wrong and for waiting, in the tints of those states", () => {
  expect(css).toMatch(/\.k2-sign\[data-tone="bad"\]\s*\{[^}]*--k2-bad-tint[^}]*--k2-bad\b/);
  expect(css).toMatch(/\.k2-sign\[data-tone="warn"\]\s*\{[^}]*--k2-warn-tint[^}]*--k2-warn-ink/);
});
