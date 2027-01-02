import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postcss from "postcss";
import selectorParser, { type Node, type Pseudo, type Selector } from "postcss-selector-parser";
import { v2Parts } from "./v2-parts";

// An island (`<solid-island>`, `<solid-client>` from @k2b/ssr) is a `display: contents` wrapper: boxes ignore it, but
// selectors do not. `.k2-bar-end > .k2-btn`, `:last-child` and `+` see the wrapper as the child or sibling, so a button
// inside a small island loses the rules of its place. The shipped v2.css therefore gets, beside every relation, the
// same relation through one wrapper. The source stays as written; this runs in scripts/build.ts.
//
// Model (islands never nest, so one path through the tree crosses at most one wrapper):
// - `A > B`   also matches `A > W > B`;
// - `A ~ B`   also matches A in a wrapper before B, B in a wrapper after A, or both; it passes any number of empty
//   wrappers (islands that render nothing);
// - `A + B`   the same, with A last and B first in its wrapper, and it steps over up to `MAX_EMPTY` empty wrappers in
//   a row, never over real content. (No selector can say "only empty wrappers between" for any number of them.) Two
//   parts of one primitive, which no island stands between, mark their rule `/* one primitive: … */` and step over
//   none, which keeps the sheet small;
// - `:first-child`, `:last-child`, `:only-child` of an element in a wrapper also need the wrapper in that place, and
//   skip any number of empty wrappers; inside `:has()` they skip none (there they relate the parts of one primitive,
//   such as a seam after a pane or the icon in a button);
// - `:has(> …)`, `:has(+ …)` and `:has(~ …)` look through a wrapper below the anchor, never past the anchor's own wrapper;
// - `:nth-child(1 of S)` and `:nth-last-child(1 of S)` count like `:first-child` and `:last-child` among the siblings that
//   match S; S is one compound per alternative (no combinator, no structural pseudo-class). A wrapper counts as a
//   sibling that matches S unless it is empty: one that holds only a popover counts too, so a button before it is
//   not the last (no island holds a popover alone today);
// - a compound without a class, id, attribute or tag (`*`, `:not(.x)`) never matches the wrapper itself; an `:is()` or
//   `:where()` whose every selector names one counts as naming one;
// - an inner part of a primitive (`parts`, from scripts/v2-parts.ts) is never in a wrapper: a relation to it, from it
//   in a sibling relation, and its first or last place need no wrapper's way;
// - the same holds for a part of a table (`TABLE_PARTS`), and empty wrappers never stand beside one either: a browser
//   moves every other element out of a table, and a wrapper with it. So its place is asked as written. Skipping empty
//   wrappers there (`tr:nth-last-child(1 of …)`) made Chromium style every row in view again at each step of a scroll;
// - a run of compounds holds at most one sibling relation.
// Not supported: an anchor in an island of its own whose sibling relation reaches outside it, such as a `Pane` that is
// an island by itself before the seam of its `Pane.Split` (`.k2-pane:has(+ .k2-seam …)` then misses it). Looking
// past the anchor's wrapper costs a restyle of the whole island on every change, on every page; render such panes
// on the server and keep the islands inside them.
// Every added part sits in `:where()`, so specificity, and with it the cascade, stays exactly as written; without a
// wrapper on the page every rule matches exactly what it matched before. A rule's selector becomes a list of whole
// selectors, one per way its last part crosses a wrapper, never one `:is()` around them all.
// What a browser pays for each form decides the last two points. WebKit sorts a rule by the class of its subject; a
// rule whose subject is one `:is()` of several selectors it checks against every element that changes. And it checks
// a `:has()` whose argument counts siblings with `:nth-*-child(… of S)` again on every change of the page. Both made
// WebKit style a page that redraws an SVG of 300 nodes (the Notebooks graph) about 20 times as long as with the plain
// sheet. Without them it takes less than three times as long, most of it for the ways through a wrapper themselves,
// and a redraw of 300 nodes still fits into a frame; leaving out the ways an inner part never needs saves a fifth of
// that. `src/v2/island-css-cost.browser.test.ts` holds it there (its comment has the measured ratios). So a `:has()`
// whose last-child question is about the app's content, not about parts of one primitive, asks it outside the
// `:has()` (the last but phone forms of a table).
// An app that inserts elements one at a time paid most for a place asked inside `:has()` (#7048). WebKit files every
// compound there that asks a place under its class or tag, also inside `:where()` and `:not()`, and looks up only what a
// new element has. `:where(:last-child)` and `W:first-child`, whose tags stand in a `:where()`, name neither, so it
// asked them again for every new element of any page, and a match (every last child) restyled below each anchor. The
// shipped sheet asks the same places by the wrappers' tags and the element's own class (`TAGGED`), which match the
// same elements (`src/v2/island-css-match.browser.test.ts`).
// A form this cannot make transparent
// (`:nth-*`, `:*-of-type`, `:empty`, a sibling relation inside `:has()` after its first step, also inside `:is()`,
// a `:has()` before a sibling relation unless it stands on an inner part, two sibling relations in a row, an escaped
// pseudo-class)
// fails the build;
// `:nth-*` is allowed on placeholders (`.k2-skel`), which never sit in an island.

const WRAPPERS = ["solid-island", "solid-client"];
const WRAPPER = `:where(${WRAPPERS})`;
const NOT_WRAPPER = ":where(:not(solid-island):not(solid-client))";
const EMPTY = ":where(solid-island:empty,solid-client:empty)";
// A structural pseudo-class that skips empty wrappers. `:nth-child(1 of S)` weighs one pseudo-class plus S, and S is
// all `:where()`, so it weighs exactly what it replaces.
const PLACE: Record<string, string> = {
  ":first-child": `:nth-child(1 of :not(${EMPTY}))`,
  ":last-child": `:nth-last-child(1 of :not(${EMPTY}))`,
  ":only-child": `:nth-child(1 of :not(${EMPTY})):where(:nth-last-child(1 of :not(${EMPTY})))`,
};
/** How a selector asks for places in a wrapper: that an element has a place in one, or that it stands in none or in one with a place. */
type Places = { of: (place: string, key: string) => string; around: (place: string) => string };
const PLACES: Places = {
  of: (place) => `:where(${place})`,
  around: (place) => `:where(:not(${WRAPPER}>*),${WRAPPER}${place}>*)`,
};
/**
 * The same, with each wrapper by its tag. `of` holds only for an element that the relation before it puts in a wrapper,
 * and names the element's own class again (`key`): WebKit files each compound in the `:where()` by itself.
 */
const TAGGED: Places = {
  of: (place, key) => `:where(solid-island>${key}${place},solid-client>${key}${place})`,
  around: (place) => `:where(:not(solid-island>*):not(solid-client>*),solid-island${place}>*,solid-client${place}>*)`,
};
/** The parts of a table, from its sections to its cells: no wrapper ever holds one or stands beside one. */
const TABLE_PARTS = new Set(["caption", "colgroup", "col", "thead", "tbody", "tfoot", "tr", "th", "td"]);
const STRUCTURAL = new Set(Object.keys(PLACE));
const LOGICAL = new Set([":is", ":where", ":not", ":matches", ":-webkit-any", ":-moz-any"]);
const PSEUDO_ELEMENTS = new Set([":before", ":after", ":first-line", ":first-letter"]);

/**
 * `internal`: the comment before the rule begins `one primitive:`, so its `+` relates two parts of one primitive.
 * `shipped`: `:has()` in the form that costs WebKit least (`TAGGED`), with last places it keeps up to date (`notedLastPlaces`).
 */
type Context = {
  inHas: boolean;
  placeholder: boolean;
  internal: boolean;
  rule: string;
  parts: ReadonlySet<string>;
  shipped: boolean;
};
const placesInHas = (context: Context): Places => (context.shipped ? TAGGED : PLACES);
/** `part`: the compound names an inner part of a primitive (`parts`), which no wrapper ever holds. */
type Compound = {
  body: string;
  key: string;
  hasSubjects: string[];
  pseudoElement: string;
  hasHas: boolean;
  part: boolean;
  /** the compound names a part of a table, which has no wrapper beside it, empty or not */
  inTable: boolean;
};
type Relation = " " | ">" | "+" | "~";
type Variant = "direct" | "wrapped" | "left" | "both";
/** How one relation crosses wrappers; `gap`: the empty wrappers a `+` steps over. */
type Step = { variant: Variant; gap: number };
/** The most empty wrappers in a row that `+` between two primitives steps over. */
export const MAX_EMPTY = 3;

const fail = (context: Context, reason: string): never => {
  throw new Error(`v2.css: ${reason} cannot see through an island wrapper in \`${context.rule}\``);
};

/** Whether a selector's subject names a class, id, tag or attribute, which a wrapper never has (or one of its own). */
const namesSomething = (selector: Selector): boolean => {
  const nodes = selector.nodes;
  let start = nodes.length;
  while (start > 0 && nodes[start - 1]!.type !== "combinator") start--;
  return nodes.slice(start).some((node) => {
    if (node.type === "class" || node.type === "id" || node.type === "attribute") return true;
    if (node.type === "tag") return !/^solid-(island|client)$/i.test(node.value);
    return node.type === "pseudo" && /^:(is|where|matches|-webkit-any)$/i.test(node.value) && node.nodes.every(namesSomething);
  });
};

/** Whether a node names a part of a table: `td`, or a list of such names (`:is(td, th)`). */
const namesTablePart = (node: Node): boolean =>
  (node.type === "tag" && TABLE_PARTS.has(node.value.toLowerCase())) ||
  (node.type === "pseudo" &&
    /^:(is|where)$/i.test(node.value) &&
    node.nodes.every((option) =>
      option.nodes.slice(option.nodes.findLastIndex((each) => each.type === "combinator") + 1).some(namesTablePart),
    ));

// A plain list of classes has the same specificity as each member. Do not split mixed lists or :where().
const classChoices = (node: Node | undefined) =>
  node?.type === "pseudo" &&
  node.value === ":is" &&
  node.nodes.length > 1 &&
  node.nodes.every((option) => option.nodes.length === 1 && option.first.type === "class")
    ? node.nodes.map((option) => option.first)
    : undefined;

/** `argument`: the compound stands in `:is()`, `:where()` or `:not()` on an element, which `onTable` says is a part of a table. */
const compound = (nodes: Node[], context: Context, argument = false, onTable = false): Compound => {
  let body = "";
  let pseudoElement = "";
  let positive = false;
  // an inner part of a primitive is never in a wrapper: its place needs no wrapper's place beside it. `:where(.part)`,
  // one compound that keeps the part's weight out of a selector, names it too.
  const names = (node: Node): boolean =>
    (node.type === "class" && context.parts.has(node.value)) ||
    (node.type === "pseudo" &&
      node.value.toLowerCase() === ":where" &&
      node.nodes.length === 1 &&
      (node.nodes[0] as Selector).nodes.every((inner) => inner.type !== "combinator") &&
      (node.nodes[0] as Selector).nodes.some(names));
  const inTable = onTable || nodes.some(namesTablePart);
  const part = inTable || nodes.some(names);
  const inWrapper = (place: string) => (part ? "" : (context.inHas ? placesInHas(context) : PLACES).around(place));
  for (const node of nodes) {
    if (node.type === "comment") continue;
    if (pseudoElement) {
      pseudoElement += String(node).trim();
      continue;
    }
    if (node.type === "pseudo") {
      const name = node.value.toLowerCase();
      // `:\66 irst-child` is `:first-child`; rather than decode every escape, an escaped name fails.
      if (name.includes("\\")) fail(context, `the escaped pseudo-class ${name}`);
      if (name.startsWith("::") || PSEUDO_ELEMENTS.has(name)) {
        pseudoElement = String(node).trim();
        continue;
      }
      if (STRUCTURAL.has(name)) {
        // inside `:has()` the plain pseudo-class: there skipping empty wrappers would cost every change of the page
        const place = context.inHas || inTable ? name : PLACE[name]!;
        body += `${place}${inWrapper(place)}`;
        continue;
      }
      // `:nth-child(1 of S)` and `:nth-last-child(1 of S)`: first or last among the siblings that match S, as
      // `:first-child` and `:last-child` are among all; empty wrappers count as none of S
      const among = /^:nth-(last-)?child\(\s*1\s+of\s+([\s\S]+)\)$/.exec(String(node).trim());
      if (among) {
        // S must count the same among the siblings in a wrapper and among the wrapper's: one compound per alternative
        const of = selectorParser().astSync(among[2] ?? "");
        of.walk((part) => {
          if (part.type === "combinator") fail(context, `a combinator in the S of ${name}`);
          if (part.type === "pseudo" && /^:(?:nth-|first-|last-|only-|empty$|has$)|-of-type$/.test(part.value.toLowerCase()))
            fail(context, `${part.value} in the S of ${name}`);
        });
        const place = `:nth-${among[1] ?? ""}child(1 of :is(${among[2]})${inTable ? "" : `:not(${EMPTY})`})`;
        body += `${place}${inWrapper(place)}`;
        continue;
      }
      if (/^:nth-|-of-type$|^:empty$/.test(name)) {
        if (!context.placeholder) fail(context, name);
        body += String(node).trim();
        continue;
      }
      if (LOGICAL.has(name)) {
        // `:is(.a, .b)` and `:where(…)` match only what each of their selectors names: a wrapper only if one of them can
        if (name !== ":not" && node.nodes.every(namesSomething)) positive = true;
        body += `${node.value}(${node.nodes.map((inner) => complex(inner, context, true, inTable)).join(",")})`;
        continue;
      }
      if (name === ":has") {
        if (context.inHas) fail(context, ":has() inside :has()");
        const inner = { ...context, inHas: true };
        const alternatives: string[] = [];
        // Not past the anchor's own wrapper: `W:has(+ …)` or `W:has(~ …)` would restyle the whole island on every
        // change inside it, on every page (cloud's shell-restyle test). A rule that must see past the wrapper says
        // "the last but popovers" with `:nth-last-child(1 of S)` instead of `:not(:has(~ :not(S)))`.
        for (const argument of node.nodes) alternatives.push(...relativeAlternatives(argument, inner));
        body += `:has(${alternatives.join(",")})`;
        continue;
      }
      body += String(node).trim();
      continue;
    }
    if (node.type === "tag" || node.type === "class" || node.type === "id" || node.type === "attribute") positive = true;
    if (node.type === "nesting") fail(context, "nesting");
    body += String(node).trim();
  }
  // The subject of an argument (`:not(:hover)`) is the element of the compound around it, which decides.
  if (!positive && !argument) body += NOT_WRAPPER;
  // For a sibling in a wrapper WebKit indexes each argument of :has() by its subject. Keep a single :has()
  // even when both siblings have alternatives. A suffix such as :hover must stay attached to the whole list.
  const choices = nodes.length === 1 ? classChoices(nodes[0]) : undefined;
  const hasSubjects = choices?.map((choice) => String(choice).trim()) ?? [body];
  const key = nodes.find((node) => node.type === "class") ?? nodes.find((node) => node.type === "attribute");
  return { body, key: String(key ?? "").trim(), hasSubjects, pseudoElement, hasHas: body.includes(":has("), part, inTable };
};

type Parsed = { lead?: Relation; compounds: Node[][]; combinators: Relation[] };

const parse = (selector: Selector, context: Context): Parsed => {
  const parsed: Parsed = { compounds: [], combinators: [] };
  let current: Node[] = [];
  for (const node of selector.nodes) {
    if (node.type !== "combinator") {
      if (node.type !== "comment") current.push(node);
      continue;
    }
    const value = node.value.trim() || " ";
    if (value !== " " && value !== ">" && value !== "+" && value !== "~") return fail(context, `the combinator ${value}`);
    if (!current.length && !parsed.compounds.length) {
      parsed.lead = value;
      continue;
    }
    parsed.compounds.push(current);
    parsed.combinators.push(value);
    current = [];
  }
  parsed.compounds.push(current);
  return parsed;
};

/** The chains of one run of compounds, each crossing at most one wrapper along a path. */
const run = (compounds: Compound[], relations: Relation[], context: Context, lead?: Relation): string[] => {
  // Relation i stands before compounds[i + offset] (with a lead, relation 0 starts at the anchor of `:has()`).
  const all: Relation[] = lead ? [lead, ...relations] : relations;
  const offset = lead ? 0 : 1;
  // Two sibling relations in a row would need the middle compound in or out of a wrapper on both sides at once.
  if (relations.filter((relation) => relation === "+" || relation === "~").length > 1) fail(context, "two sibling relations in a row");
  const choices = all.map((relation, index): Step[] => {
    // A descendant relation already spans wrappers. An inner part stands where its primitive put it.
    if (relation === " " || (relation === ">" && compounds[index + offset]?.part)) return [{ variant: "direct", gap: 0 }];
    if (relation === ">")
      return [
        { variant: "direct", gap: 0 },
        { variant: "wrapped", gap: 0 },
      ];
    // Inside `:has()` only its lead may be a sibling relation; the anchor's side is handled by the `:has()` itself.
    if (context.inHas && !(lead && index === 0)) fail(context, "a sibling relation inside :has() after its first step");
    const left = compounds[index + offset - 1];
    // The left side in a wrapper needs `:has()` around it, and `:has()` does not nest. An inner part is never in one.
    if (left?.hasHas && !left.part && !context.inHas) fail(context, ":has() before a sibling relation");
    const right = compounds[index + offset];
    // a side that is an inner part of a primitive is never in a wrapper
    const variants = (
      left && !context.inHas ? (["direct", "wrapped", "left", "both"] as Variant[]) : (["direct", "wrapped"] as Variant[])
    ).filter(
      (variant) =>
        !(right?.part && (variant === "wrapped" || variant === "both")) && !(left?.part && (variant === "left" || variant === "both")),
    );
    const noGap = context.internal || left?.inTable || right?.inTable;
    const gaps = relation === "+" && !noGap ? Array.from({ length: MAX_EMPTY + 1 }, (_, gap) => gap) : [0];
    return variants.flatMap((variant) => gaps.map((gap) => ({ variant, gap })));
  });
  const combos: Step[][] = [[]];
  for (const options of choices) combos.splice(0, combos.length, ...combos.flatMap((combo) => options.map((option) => [...combo, option])));
  const sibling = (relation?: Relation) => relation === "+" || relation === "~";
  // Compound k in a wrapper as seen from the relation before it (`entered`) and from the sibling relation after it
  // (`leaves`). Both describe the same element, so they must agree: an element in a wrapper between two siblings is
  // first and last in that one wrapper.
  const place = (combo: Step[], k: number) => {
    const before = all[k - offset];
    const after = all[k - offset + 1];
    const into = combo[k - offset]?.variant;
    const out = combo[k - offset + 1]?.variant;
    const entered = !!before && (into === "wrapped" || into === "both");
    const leaves = sibling(after) && (out === "left" || out === "both");
    return { before, after, entered, leaves };
  };
  const kept = combos.filter((combo) => {
    let wrappers = combo.reduce((sum, step) => sum + (step.variant === "direct" ? 0 : step.variant === "both" ? 2 : 1), 0);
    for (let k = 0; k < compounds.length; k++) {
      const { before, after, entered, leaves } = place(combo, k);
      // Siblings inside one wrapper have no wrapper between them, empty or not.
      if (entered && !leaves && after === "+" && (combo[k - offset + 1]?.gap ?? 0) > 0) return false;
      if (!leaves || !before) continue;
      // Under `>` the wrapper takes the element's place (`P > W:has(> B)`), so `>` itself stays direct.
      if (before === ">" && entered) return false;
      if (sibling(before)) {
        if (!entered) return false;
        wrappers--;
      }
    }
    return wrappers <= 1 || (combo.filter((step) => step.variant === "both").length === 1 && wrappers === 2);
  });
  return kept.map((combo) => {
    let chain = "";
    compounds.forEach((part, k) => {
      const { before, after, entered, leaves } = place(combo, k);
      const step = combo[k - offset];
      if (before && step) {
        const relation = before === "+" ? `+${`${EMPTY}+`.repeat(step.gap)}` : before;
        chain += entered && !leaves ? `${relation}${WRAPPER}>` : relation;
      }
      // a side that leaves its wrapper stands in the wrapper's own `:has()`
      const places = context.inHas || leaves ? placesInHas(context) : PLACES;
      const first = (key: string) => (before === "+" && entered ? places.of(":first-child", key) : "");
      const last = (key: string) => (after === "+" && leaves ? places.of(":last-child", key) : "");
      chain += leaves
        ? `${WRAPPER}:has(${part.hasSubjects.map((subject) => `>${subject}${first(part.key || subject)}${last(part.key || subject)}`).join(",")})`
        : `${part.body}${first(part.key)}`;
    });
    return chain.trim();
  });
};

const segments = (parsed: Parsed, context: Context, argument = false, onTable = false) => {
  const last = parsed.compounds.length - 1;
  const compounds = parsed.compounds.map((nodes, index) => compound(nodes, context, argument && index === last, onTable && index === last));
  const groups: { compounds: Compound[]; relations: Relation[] }[] = [{ compounds: [compounds[0]!], relations: [] }];
  parsed.combinators.forEach((combinator, index) => {
    const part = compounds[index + 1]!;
    if (combinator === " ") groups.push({ compounds: [part], relations: [] });
    else {
      const group = groups.at(-1)!;
      group.compounds.push(part);
      group.relations.push(combinator);
    }
  });
  return groups;
};

const join = (chains: string[], pseudoElement: string) =>
  chains.length === 1 ? `${chains[0]}${pseudoElement}` : `:is(${chains.join(",")})${pseudoElement}`;

const complex = (selector: Selector, context: Context, argument = false, onTable = false): string => {
  const parsed = parse(selector, context);
  if (parsed.lead) fail(context, "a relative selector outside :has()");
  return segments(parsed, context, argument, onTable)
    .map((group) => join(run(group.compounds, group.relations, context), group.compounds.at(-1)!.pseudoElement))
    .join(" ");
};

const relativeAlternatives = (selector: Selector, context: Context) => {
  const parsed = parse(selector, context);
  // Keep the entire relative path in each argument. In :has(:is(.a > .b, …)) only .b must be below
  // the anchor: .a can be the anchor itself. Separate paths also let WebKit index each argument by .b.
  const compounds = parsed.compounds.map((nodes) => compound(nodes, context));
  return run(compounds, parsed.combinators, context, parsed.lead);
};

/**
 * A selector of a rule as whole selectors: one for each way its last part (the subject's run of compounds) crosses a
 * wrapper. The parts before it keep their alternatives in `:is()`.
 */
const ruleSelectors = (selector: Selector, context: Context): string[] => {
  const parsed = parse(selector, context);
  if (parsed.lead) fail(context, "a relative selector outside :has()");
  // Expose the subject to the browser's class index. Keep authored :has() checks shared across the list.
  const subject = parsed.compounds.at(-1)!;
  const choices = classChoices(subject[0]);
  if (choices && !context.rule.includes(":has(")) {
    return choices.flatMap((choice) =>
      paths({ ...parsed, compounds: [...parsed.compounds.slice(0, -1), [choice, ...subject.slice(1)]] }, context),
    );
  }
  return paths(parsed, context);
};

const paths = (parsed: Parsed, context: Context): string[] => {
  const groups = segments(parsed, context);
  const subject = groups.at(-1)!;
  const before = groups
    .slice(0, -1)
    .map((group) => join(run(group.compounds, group.relations, context), group.compounds.at(-1)!.pseudoElement))
    .join(" ");
  return run(subject.compounds, subject.relations, context)
    .map((chain) => `${before ? `${before} ` : ""}${chain}${subject.compounds.at(-1)!.pseudoElement}`)
    .map((selector) => (context.shipped ? notedLastPlaces(selector) : selector));
};

/** The pseudo-class whose argument holds `node`. */
const pseudoAround = (node: Node): Pseudo => (node.parent as Selector).parent as Pseudo;
/** The nodes between two combinators around `node`. */
const compoundAround = (node: Node): Node[] => {
  const { nodes } = node.parent as Selector;
  const at = nodes.indexOf(node as Selector["nodes"][number]);
  const end = nodes.findIndex((each, index) => index > at && each.type === "combinator");
  return nodes.slice(nodes.findLastIndex((each, index) => index < at && each.type === "combinator") + 1, end < 0 ? undefined : end);
};
/**
 * What names the element that `node` asks: a class, attribute or tag beside it, the classes of an `:is()` there, or what
 * names the compound around. Nothing does in `:has(> :last-child)`, which the check `v2-unkeyed-has` reports.
 */
const namesAround = (node: Node): string[] => {
  const beside = compoundAround(node);
  for (const type of ["class", "attribute", "tag"]) {
    const name = beside.find((each) => each.type === type);
    if (name) return [String(name).trim()];
  }
  const choices = beside.filter((each) => each !== node).flatMap((each) => classChoices(each) || []);
  if (choices.length) return choices.map((choice) => String(choice).trim());
  const around = pseudoAround(node);
  return around.value === ":has" ? ["*"] : namesAround(around);
};

/** Where a selector asks an element above its subject for a last place. What stands in a `:has()` is not meant. */
const lastPlacesAbove = (selector: Selector, inAbove = false): Pseudo[] =>
  selector.nodes.flatMap((node, at) => {
    if (node.type !== "pseudo" || node.value === ":has") return [];
    const above = inAbove || selector.nodes.slice(at).some(({ type }) => type === "combinator");
    if (node.value === ":nth-last-child") return above ? [node] : [];
    return node.nodes.flatMap((inner) => lastPlacesAbove(inner, above));
  });

/**
 * A selector with a `:has()` that WebKit also asks again for what stands in an element that was or becomes the last.
 * When something comes or goes at an end, WebKit styles the elements before it again, and what stands in them only after
 * a note that a selector asked for their place on its behalf. `:nth-last-child(1 of S)` leaves that note, but not in a
 * selector that holds a `:has()`, which WebKit checks in another way: a toolbar kept the look of the last one after
 * something came behind its island (#6808). `:nth-last-child(n)`, which every element matches, leaves it there too. It
 * stands first, because WebKit stops at the first part that does not match. `:nth-child(1 of S)` needs no help.
 */
const notedLastPlaces = (selector: string): string => {
  if (!selector.includes(":has(") || !selector.includes(":nth-last-child(1 of ")) return selector;
  const root = selectorParser().astSync(selector);
  for (const place of root.nodes.flatMap((each) => lastPlacesAbove(each)))
    place.parent?.insertBefore(place, selectorParser.pseudo({ value: ":where(:nth-last-child(n))" }));
  return String(root);
};

/** Asks the parent of `name`. `:not(*)` stands first: a browser reads a selector from its end and must come to the `:has()`. */
const besideItself = (name: string): string => `:not(*)>:has(>${name}+${name})>${name}`;

/**
 * A rule that matches nothing and keeps WebKit's look up to date. When an element comes or goes, WebKit asks
 * `.a:has(> .b:last-child)` again for the neighbour that was or becomes last, but only below a parent that carries a mark.
 * The mark "my children ask for the last place" does not last: `:has()` sets it while WebKit styles the anchor, and WebKit
 * clears it when it goes on to the children, so the anchor kept an outdated look, also with v2.css as written. The mark "a
 * `:has()` asks for siblings here" lasts, and below it WebKit asks both neighbours of a change again. So for each element
 * that a `:has()` of the sheet asks for a place, the rule asks its parent for two of them side by side. A wrapper is
 * asked for its place on behalf of the element in it, so only a wrapper that holds such an element is marked: one around
 * a whole app costs nothing.
 *
 * It never asks an element for its place. That would set the lost mark too, but the browser then styles the element
 * again, with everything in it, whenever something comes or goes beside it: a table, a pane or a whole app.
 *
 * Only WebKit gets the rule. Chromium keeps no outdated look, and there the same marks make every change restyle all
 * elements beside it. `-webkit-nbsp-mode` is a property that only WebKit knows.
 */
export const placeMarks = (css: string): string => {
  const marks = new Set<string>();
  postcss.parse(css).walkRules((rule) => {
    if (!rule.selector.includes(":has(") || !rule.selector.includes("-child")) return;
    selectorParser((root) =>
      root.walkPseudos((has) => {
        if (has.value !== ":has") return;
        has.walkPseudos((asked) => {
          if (!STRUCTURAL.has(asked.value)) return;
          const wrapper = compoundAround(asked).find((each) => WRAPPERS.includes(String(each).trim()));
          const held = wrapper && pseudoAround(asked).value !== ":has";
          for (const name of namesAround(held ? pseudoAround(asked) : asked))
            marks.add(held ? `${besideItself(String(wrapper).trim())}>${name}` : besideItself(name));
        });
      }),
    ).processSync(rule.selector);
  });
  return marks.size ? `@supports (-webkit-nbsp-mode:normal){${[...marks].sort().join(",")}{color:inherit}}` : "";
};

/**
 * v2.css as it ships: every relation also holds through one island wrapper, except where an inner part needs none,
 * `:has()` stands in the form that costs WebKit least, `notedLastPlaces` keeps the last places beside it up to date, and
 * `placeMarks` ends the sheet.
 */
export const shippedV2Css = (css: string, parts = v2Parts()): string => {
  const sheet = transparentIslands(css, parts, true);
  return `${sheet}\n${placeMarks(sheet)}\n`;
};

/**
 * The sources of the shipped v2.css in order, relative to the package: v2.css through island wrappers, then as written
 * the look and the glide of a segmented control, which v1 has too, and the stylesheets of the chart and of the time calendar, so all
 * three also stand in a page that loads only v2.css.
 */
export const V2_SHEET_SOURCES = [
  { path: "src/v2/v2.css", islands: true },
  { path: "src/styles/segmented-tokens.css", islands: false },
  { path: "src/styles/segmented-glide.css", islands: false },
  { path: "src/styles/chart.css", islands: false },
  { path: "src/v2/time-calendar/time-calendar.css", islands: false },
] as const;

/** The shipped v2.css of the package at `uiRoot`: its sources in order, one line break between them. */
export const shippedV2Sheet = (uiRoot: string): string =>
  V2_SHEET_SOURCES.map(({ path, islands }) => {
    const css = readFileSync(resolve(uiRoot, path), "utf8");
    return islands ? shippedV2Css(css) : css;
  }).join("\n");

/** A list of selectors as whole selectors that also hold through one island wrapper (see `ruleSelectors`). */
const throughIslands = (list: string, parts: ReadonlySet<string>, shipped: boolean): string =>
  selectorParser()
    .astSync(list)
    .nodes.flatMap((selector) => {
      const text = String(selector).trim();
      return ruleSelectors(selector, {
        inHas: false,
        placeholder: text.includes(".k2-skel"),
        internal: false,
        rule: text,
        parts,
        shipped,
      });
    })
    .join(", ");

/**
 * The prelude of `@scope (roots) to (limits)` with its roots and limits through island wrappers, as a rule's selector:
 * a bar whose root crosses a wrapper (`.k2-scroll > solid-island > .k2-unsaved`) still starts its scope.
 */
const scopePrelude = (params: string, parts: ReadonlySet<string>, shipped: boolean): string => {
  const { roots, limits } = scopeLists(params);
  return [
    roots === undefined ? "" : `(${throughIslands(roots, parts, shipped)})`,
    limits === undefined ? "" : `to (${throughIslands(limits, parts, shipped)})`,
  ]
    .filter(Boolean)
    .join(" ");
};

/**
 * The last index of the comment or string that opens at `start` (a string past its escaped quotes), `start` itself if
 * none opens there, the end of `text` if it never closes. A quote inside a comment opens no string.
 */
export const skipQuoted = (text: string, start: number): number => {
  if (text.startsWith("/*", start)) {
    const end = text.indexOf("*/", start + 2);
    return end < 0 ? text.length : end + 1;
  }
  if (text[start] !== '"' && text[start] !== "'") return start;
  for (let index = start + 1; index < text.length; index++) {
    if (text[index] === "\\") index += 1;
    else if (text[index] === text[start]) return index;
  }
  return text.length;
};

/** The selector lists of an `@scope` prelude: `(roots)`, `(roots) to (limits)`, `to (limits)` or none. */
export const scopeLists = (params: string): { roots?: string; limits?: string } => {
  let rest = params.trim();
  const list = (): string => {
    let depth = 0;
    for (let index = 0; index < rest.length; index++) {
      const skipped = skipQuoted(rest, index);
      if (skipped !== index) {
        index = skipped;
        continue;
      }
      if (rest[index] === "(") depth += 1;
      if (rest[index] === ")" && --depth === 0) {
        const inner = rest.slice(1, index);
        rest = rest.slice(index + 1).trim();
        return inner;
      }
    }
    throw new Error(`v2-island-css: an unclosed @scope prelude: ${params}`);
  };
  const roots = rest.startsWith("(") ? list() : undefined;
  let limits: string | undefined;
  if (/^to\s*\(/i.test(rest)) {
    rest = rest.slice(2).trim();
    limits = list();
  }
  if (rest) throw new Error(`v2-island-css: an @scope prelude this cannot read: ${params}`);
  return { roots, limits };
};

/**
 * `css` with every relation also through one island wrapper; `parts`: the inner parts of primitives, which need none.
 * `shipped` changes what a browser pays and never what matches; `shippedV2Css` is the sheet as it ships.
 */
export const transparentIslands = (css: string, parts: ReadonlySet<string> = new Set(), shipped = false): string => {
  const root = postcss.parse(css);
  root.walkAtRules("scope", (scope) => {
    scope.params = scopePrelude(scope.params, parts, shipped);
  });
  root.walkRules((rule) => {
    if (rule.parent?.type === "atrule" && /keyframes$/i.test((rule.parent as postcss.AtRule).name)) return;
    const marker = rule.prev();
    const internal = marker?.type === "comment" && /^one primitive:\s*\S/.test(marker.text);
    const selectors = selectorParser().astSync(rule.selector);
    rule.selector = selectors.nodes
      .flatMap((selector) => {
        const text = String(selector).trim();
        return ruleSelectors(selector, { inHas: false, placeholder: text.includes(".k2-skel"), internal, rule: text, parts, shipped });
      })
      .join(",\n");
  });
  return root.toString();
};
