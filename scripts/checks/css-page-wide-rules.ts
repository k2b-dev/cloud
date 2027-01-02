import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { compounds, cssSelectors, matchesArguments, splitTopLevel, withoutFunctions } from "./css-has-scope";
import { listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * When an element comes or goes, Chromium asks which rules with `+` or `~` can concern what stands beside it. Three
 * shapes make a small change style far more than its own place (#6986); each was measured with one rule at a time:
 *
 * - No name before `+` or `~`, and none on the styled part: `> * + *`, `h2 + *`, `> :not([hidden]) ~ :not([hidden])`,
 *   `* + .a *`, `h2 + .a span`. A tag is no name. It joins one set for the whole page. In every list whose own rows have a `+` rule, an element that comes
 *   or goes then styles the whole list again, with everything inside it. One such rule is enough, so removing one of two
 *   changes nothing.
 * - No name after `+` or `~`: `.a + *`, `.a + :not(.b)`, `.a ~ :not([data-b])`, `.a + div`. The browser tries such a
 *   rule on every element, so every list of the page counts as one whose rows have a `+` rule. A name above does not
 *   help the lists inside that element, and `.shell > .main ~ *` stands above the whole page. `:where(.shell > *)` as
 *   the part after `+` or `~` does help: the browser asks for the parent before it looks at what stands beside.
 * - `[class~="a"] *` and `[class~="a"] span`: each class that changes, on any element, styles all of these below it.
 *
 * So after `+` or `~` a rule names a class, an id or an attribute on that part, or its parent (UI-36). A tag alone is
 * refused, whatever stands above it: the rule knows no places, so it cannot tell a small part of a page from one that
 * holds the page. It reads selectors and measures nothing. It does not read what Tailwind, its plugins or a script
 * write.
 *
 * One exception: in `.a:has(~ *)` and `.a:has(> .b + *)`, what stands after `+` or `~` is beside `.a` or a child of it,
 * and `.a` names that place. Measured, these leave the lists elsewhere on the page alone. `.a:has(.b + *)` reaches
 * any depth and is refused.
 */

/** The folders whose stylesheets `global.css` brings to every page. What they import from elsewhere is read too. */
const PAGE_WIDE_STYLES = ["packages/cloud/src/styles", "packages/ui/src/styles", "packages/ui/src/v2"];

/** A rule that is there already, as `file:selector` with nesting resolved. The list only gets shorter. */
export type Known = { reason: string; rules: string[] };

const KNOWN: Known[] = [
  {
    reason: "The lines between and around the cells of a table name the cell by its tag.",
    rules: [
      "packages/cloud/src/styles/code-project.port.css:.cp-clist tbody + tbody > tr:first-child td",
      "packages/ui/src/styles/content-parity.css:.k2b-ui .k2b-content-markdown tbody tr + tr > td",
      "packages/ui/src/styles/index.css:.k2b-ui .k2b-data-table__head-row > th + th",
      "packages/ui/src/styles/index.css:.k2b-ui .k2b-data-table__row > td + td",
      "packages/ui/src/styles/index.css:.k2b-ui .k2b-data-table__row:last-child > td + td",
      "packages/ui/src/styles/index.css:.k2b-ui .k2b-data-table__foot-row > td + td",
      'packages/ui/src/styles/index.css:.k2b-ui .k2b-data-table__row[data-last="true"] > td + td',
      'packages/ui/src/styles/index.css:.k2b-ui .k2b-table-shell[data-priorities="3"] .k2b-data-table__row[data-details-open="true"]:not([data-last="true"]) > td + td',
      'packages/ui/src/styles/index.css:.k2b-ui .k2b-table-shell[data-priorities] .k2b-data-table__row[data-details-open="true"]:not([data-last="true"]) > td + td',
      "packages/ui/src/v2/v2.css:.k2-ui .k2-table > :where(thead, tbody) > tr > [data-select] + th, .k2-ui .k2-table > :where(thead, tbody) > tr > [data-select] + td, .k2-ui .k2-table > :where(thead, tbody) > tr > [data-row-action] + th, .k2-ui .k2-table > :where(thead, tbody) > tr > [data-row-action] + td",
      "packages/ui/src/v2/v2.css:.k2-ui .k2-table > :where(thead, tbody) > tr > [data-select] + th, .k2-ui .k2-table > :where(thead, tbody) > tr > [data-select] + td, .k2-ui .k2-table > :where(thead, tbody) > tr > [data-row-action] + th, .k2-ui .k2-table > :where(thead, tbody) > tr > [data-row-action] + td",
      "packages/ui/src/v2/v2.css:.k2-ui .k2-table > thead[data-hidden] + tbody",
    ],
  },
  {
    reason: "Items of a list, a navigation or a row of facts that content or a screen writes without a class of their own.",
    rules: [
      "packages/cloud/src/styles/code-page.css:.cloud-code__feed > li + li",
      "packages/cloud/src/styles/code-project.port.css:.cp-new-sugg li + li",
      "packages/cloud/src/styles/effects.css:.assistant-markdown-block :where(li + li)",
      'packages/cloud/src/styles/minimal-layout.css:.minimal-layout-footer[data-ui="v2"][data-reception] nav a + a::before',
      "packages/ui/src/v2/v2.css:.k2-ui .k2-calendar-week, .k2-ui .k2-calendar-agenda > section + section",
      "packages/ui/src/v2/v2.css:.k2-ui .k2-lightbox-facts :is(dt, dd + dd)",
      "packages/ui/src/v2/v2.css:.k2-ui .k2-settings-rail > button + button",
    ],
  },
  {
    reason: "Two spans or icons that stand side by side in one line, with no class of their own.",
    rules: [
      "packages/ui/src/styles/index.css:.k2b-ui .k2b-text-input__icon > i + i",
      "packages/ui/src/styles/index.css:.k2b-ui .k2b-input-shell:focus-within .k2b-text-input__icon > i + i",
      "packages/ui/src/styles/surfaces-widgets-parity.css:.k2b-ui .k2b-notice-card__eyebrow > span + span",
      "packages/ui/src/v2/time-calendar/time-calendar.css:.k2-ui .k2-tcal-more > span + span, .k2-ui .k2-tcal-number > span + span",
      "packages/ui/src/v2/time-calendar/time-calendar.css:.k2-ui .k2-tcal-more > span + span, .k2-ui .k2-tcal-number > span + span",
      "packages/ui/src/v2/v2.css:.k2-ui .k2-lightbox-notice > span + span",
    ],
  },
  {
    reason: "The icon in the box of a checkbox, found by its tag after an input that has no class.",
    rules: [
      'packages/ui/src/styles/index.css:.k2b-ui .k2b-check > input:checked + .k2b-check__control > i, .k2b-ui .k2b-check[data-indeterminate="true"] .k2b-check__control > i',
    ],
  },
  {
    reason: "A control after another part of the same field or line, found by its tag.",
    rules: [
      "packages/cloud/src/styles/code-project.port.css:.cp-sx p + .cp-diff, .cp-sx .cp-lead + p",
      "packages/ui/src/styles/index.css:.k2b-ui .k2b-command-outcome > :where(.k2b-command-outcome__text) + button",
      'packages/ui/src/styles/index.css:.k2b-ui .k2b-choice-trigger[data-clearable="true"] + input + .k2b-choice-control__clear, .k2b-ui .k2b-choice-trigger[data-clearable="true"] + .k2b-choice-control__clear, .k2b-ui .k2b-combobox__input[data-clearable="true"] .k2b-choice-control__clear',
      'packages/ui/src/v2/v2.css:.k2-ui .k2-table .k2-cell-line > .k2-cell-sign + .k2-row-open, .k2-ui .k2-table .k2-cell-line[data-cell-control] > .k2-cell-sign ~ :is(a, .k2-btn[data-variant="text"])',
    ],
  },
  {
    reason:
      "Which controls stand beside each other in a row, found by their tags, because an application writes its own links and buttons there.",
    rules: [
      "packages/ui/src/v2/v2.css:.k2-ui .k2-row[data-select-row] a:has(~ a, ~ button, ~ label, ~ .k2-mark), .k2-ui .k2-row[data-select-row] button:has(~ a, ~ button, ~ label, ~ .k2-mark), .k2-ui .k2-row[data-select-row] label:has(~ a, ~ button, ~ label, ~ .k2-mark), .k2-ui .k2-row[data-select-row] summary:has(~ a, ~ button, ~ label, ~ .k2-mark), .k2-ui .k2-row[data-select-row] .k2-mark:has(~ a, ~ button, ~ label, ~ .k2-mark)",
      "packages/ui/src/v2/v2.css:.k2-ui .k2-row[data-select-row] a ~ a, .k2-ui .k2-row[data-select-row] a ~ button, .k2-ui .k2-row[data-select-row] a ~ label, .k2-ui .k2-row[data-select-row] a ~ summary, .k2-ui .k2-row[data-select-row] a ~ .k2-mark, .k2-ui .k2-row[data-select-row] button ~ a, .k2-ui .k2-row[data-select-row] button ~ button, .k2-ui .k2-row[data-select-row] button ~ label, .k2-ui .k2-row[data-select-row] button ~ summary, .k2-ui .k2-row[data-select-row] button ~ .k2-mark, .k2-ui .k2-row[data-select-row] label ~ a, .k2-ui .k2-row[data-select-row] label ~ button, .k2-ui .k2-row[data-select-row] label ~ label, .k2-ui .k2-row[data-select-row] label ~ summary, .k2-ui .k2-row[data-select-row] label ~ .k2-mark, .k2-ui .k2-row[data-select-row] .k2-mark ~ a, .k2-ui .k2-row[data-select-row] .k2-mark ~ button, .k2-ui .k2-row[data-select-row] .k2-mark ~ label, .k2-ui .k2-row[data-select-row] .k2-mark ~ summary, .k2-ui .k2-row[data-select-row] .k2-mark ~ .k2-mark",
    ],
  },
];

type Part = { compound: string; combinator: string };

/** Each part of one selector with the combinator before it. */
const partsOf = (selector: string): Part[] => {
  let rest = selector.trim();
  return compounds(selector).map((compound) => {
    const at = rest.indexOf(compound);
    const combinator = rest.slice(0, at).trim() || " ";
    rest = rest.slice(at + compound.length);
    return { compound, combinator };
  });
};

type List = { pseudo: string; selectors: string[] };

/** The selectors inside each pseudo-class of a part that takes some, one level deep. */
const listsIn = (compound: string): List[] => {
  const lists: List[] = [];
  let depth = 0;
  for (let index = 0; index < compound.length; index++) {
    if (compound[index] === "(" && depth++ === 0) {
      const pseudo = /:(is|where|not|has|nth-child|nth-last-child)$/i.exec(compound.slice(0, index))?.[1]?.toLowerCase();
      const [argument = ""] = matchesArguments(`:is${compound.slice(index)}`);
      const list = pseudo?.startsWith("nth-") ? /^[^(]*?\sof\s+(.*)$/is.exec(argument)?.[1] : argument;
      if (pseudo && list) lists.push({ pseudo, selectors: splitTopLevel(list, ",") });
    }
    if (compound[index] === ")") depth--;
  }
  return lists;
};

/** Whether every selector of one `:is()` or `:where()` of a part ends like this. */
const everyEnd = (compound: string, like: (end: Part, parent: Part | undefined) => boolean): boolean =>
  listsIn(compound).some(
    ({ pseudo, selectors }) =>
      (pseudo === "is" || pseudo === "where") &&
      selectors.every((selector) => {
        const parts = partsOf(selector);
        return parts.length > 0 && like(parts.at(-1)!, parts.at(-2));
      }),
  );

/** Whether a part names a class, an id or an attribute. What `:not()` leaves out is no name. */
const hasName = (compound: string): boolean =>
  /[.#[]/.test(withoutFunctions(compound)) || everyEnd(compound, (end) => hasName(end.compound));

/** Whether a part names itself or its parent, as `:where(.list > *)` does. */
const isKnown = (compound: string): boolean =>
  hasName(compound) ||
  everyEnd(
    compound,
    (end, parent) => isKnown(end.compound) || (end.combinator === ">" && parent !== undefined && hasName(parent.compound)),
  );

/** Whether a part names not even a tag: `*`, `:not([hidden])`. */
const isAnything = (compound: string): boolean =>
  !hasName(compound) && !/^[a-zA-Z]/.test(withoutFunctions(compound)) && !everyEnd(compound, (end) => !isAnything(end.compound));

/** What a selector inside a pseudo-class knows from outside. */
type Around = {
  /** The part that the whole rule styles. */
  styled: string;
  /** The last part of this selector is an element that the rule already names outside. */
  known: boolean;
  /** The selector is an argument of a `:has()` on a part that names itself or its parent. */
  anchored: boolean;
};

const refuses = (selector: string, around?: Around): boolean =>
  splitTopLevel(selector, ",").some((single) => {
    const parts = partsOf(single);
    const styled = around?.styled ?? parts.at(-1)!.compound;
    return parts.some(({ compound, combinator }, index) => {
      // Beside the element of the `:has()`, or among its children.
      const byAnchor =
        around?.anchored === true && parts.slice(0, index + 1).every((part, at) => (at ? /[+~]/ : /[>+~]/).test(part.combinator));
      const known = (index === parts.length - 1 && around?.known === true) || isKnown(compound);
      if (/[+~]/.test(combinator)) {
        const before = parts[index - 1]?.compound;
        // With no name before it, the styled part carries one itself, and so does the last part here. A tag is no name.
        const named = hasName(styled) && (around?.known === true || hasName(parts.at(-1)!.compound));
        if ((!known && !byAnchor) || (before !== undefined && !hasName(before) && (!named || isAnything(compound)))) return true;
      }
      if (!hasName(compound) && parts.slice(0, index).some((part) => /\[class(?:[~*^$|]?=|\])/.test(part.compound))) return true;
      // `:nth-child(… of …)` and `:has()` ask other elements than the part they stand on.
      return listsIn(compound).some(({ pseudo, selectors }) =>
        selectors.some((inner) =>
          refuses(inner, {
            styled,
            known: known && (pseudo === "is" || pseudo === "where" || pseudo === "not"),
            anchored: pseudo === "has" && known,
          }),
        ),
      );
    });
  });

/** Whether a rule with this selector makes a small change style more than its own place, at any depth of it. */
export const isPageWide = (selector: string): boolean =>
  // What stands in a string or behind a backslash is text, not a bracket or a combinator.
  refuses(selector.replace(/\\./g, "x").replace(/"[^"]*"|'[^']*'/g, '""'));

/** The rules of one stylesheet that make a small change style more than its own place, nesting resolved. */
export const pageWideRulesOf = (source: string): { selector: string; line: number }[] =>
  // `@utility name` makes the class `.name`, which `&` inside it stands for.
  cssSelectors(source.replace(/@utility\s+(?=[\w-])/g, ".")).filter(({ selector }) => isPageWide(selector));

/** The stylesheets of every page: those of the folders, and each file that one of them imports by a path. */
const pageStylesheets = (root: string): string[] => {
  const files = new Set(PAGE_WIDE_STYLES.flatMap((folder) => listFiles(join(root, folder), /\.css$/)));
  for (const file of files) {
    for (const [, path] of readFileSync(file, "utf8").matchAll(/@import\s+["'](\.[^"']+\.css)["']/g)) {
      const imported = resolve(dirname(file), path!);
      if (existsSync(imported)) files.add(imported);
    }
  }
  return [...files].sort();
};

const CHEAPER =
  'Put the space on the parent (`gap`), or ask the child for its own place: `> :not(:first-child)`, and `:not(:nth-child(1 of :not([hidden])))` when hidden children must not count. With `+` or `~`, name a class on the part after it (`.a + .b`), or its parent: `.list > .a + :where(.list > *)`. With no name before `+` or `~`, give the part before the sign or the styled part a name: `.b + .a span` or `h2 + .a .b`, not `h2 + .a span`. Write `.a *` instead of `[class~="a"] *`.';

export const pageWideRules = (known: Known[]): Rule => ({
  name: "css-page-wide-rules",
  description: "No stylesheet of every page gets a new rule that makes a small change style the whole page or a whole list again",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    // One entry stands for one rule, so that a second copy of a known rule is a new one.
    const unused = known.flatMap((group) => group.rules);
    for (const file of pageStylesheets(workspaceRoot)) {
      const path = relative(workspaceRoot, file);
      for (const { selector, line } of pageWideRulesOf(readFileSync(file, "utf8"))) {
        const at = unused.indexOf(`${path}:${selector}`);
        if (at >= 0) {
          unused.splice(at, 1);
          continue;
        }
        findings.push({
          file: path,
          line,
          message: `\`${selector}\` makes a small change style the whole page or a whole list again. ${CHEAPER}`,
        });
      }
    }
    for (const entry of unused) {
      findings.push({
        file: "scripts/checks/css-page-wide-rules.ts",
        message: `The known rule \`${entry}\` is gone or no longer of this kind. Remove its line from \`KNOWN\`.`,
      });
    }
    return findings;
  },
});

export const rule: Rule = pageWideRules(KNOWN);
