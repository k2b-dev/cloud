import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { compounds, cssSelectors, matchesArguments, splitTopLevel, withoutFunctions } from "./css-has-scope";
import { listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * When an element comes or goes, Chromium asks which rules with `+` or `~` can concern what stands beside it. Three
 * shapes make a small change style far more than its own place (#6986); each was measured with one rule at a time:
 *
 * - No name before `+` or `~`, and none on the styled part: `> * + *`, `h2 + *`, `> :not([hidden]) ~ :not([hidden])`,
 *   `* + .a *`. It joins one set for the whole page. In every list whose own rows have a `+` rule, an element that comes
 *   or goes then styles the whole list again, with everything inside it. One such rule is enough, so removing one of two
 *   changes nothing.
 * - No name after `+` or `~`, and none above it: `.a + *`, `.a + :not(.b)`, `.a ~ :not([data-b])`, `.a + div`. The
 *   browser tries such a rule on every element, so every list of the page counts as one whose rows have a `+` rule.
 * - `[class~="a"] *` and `[class~="a"] span`: each class that changes, on any element, styles all of these below it.
 *
 * Not refused, because pages hold many of them: a tag on both sides (`span + span`). It styles every such tag in a list
 * whose rows have a `+` rule, not the whole list.
 */

/** The folders whose stylesheets `global.css` brings to every page. */
const PAGE_WIDE_STYLES = ["packages/cloud/src/styles", "packages/ui/src/styles", "packages/ui/src/v2"];

/** Exceptions, each with its reason in a comment beside it: `file:selector start`. */
const EXCEPTIONS = new Set<string>([]);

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

/** The selectors inside each `:is()`, `:where()` or `:not()` of a part, without those of a list inside a list. */
const listsIn = (compound: string): { not: boolean; selectors: string[] }[] => {
  const lists: { not: boolean; selectors: string[] }[] = [];
  let depth = 0;
  for (let index = 0; index < compound.length; index++) {
    if (compound[index] === "(" && depth++ === 0) {
      const name = /:(is|where|not)$/.exec(compound.slice(0, index))?.[1];
      const [argument] = matchesArguments(`:is${compound.slice(index)}`);
      if (name && argument !== undefined) lists.push({ not: name === "not", selectors: splitTopLevel(argument, ",") });
    }
    if (compound[index] === ")") depth--;
  }
  return lists;
};

/** Whether every selector of an `:is()` or `:where()` of a part ends in a part like this. */
const everyEnd = (compound: string, like: (compound: string) => boolean): boolean =>
  listsIn(compound).some(({ not, selectors }) => !not && selectors.every((selector) => like(compounds(selector).at(-1) ?? "*")));

/** Whether a part names a class, an id or an attribute. What `:not()` leaves out is no name. */
const hasName = (compound: string): boolean => /[.#[]/.test(withoutFunctions(compound)) || everyEnd(compound, hasName);

/** Whether a part names not even a tag: `*`, `:not([hidden])`. */
const isAnything = (compound: string): boolean =>
  !hasName(compound) && !/^[a-zA-Z]/.test(withoutFunctions(compound)) && !everyEnd(compound, (end) => !isAnything(end));

/** An element that holds the page: a name on it says nothing about the place of a rule. */
const HOLDS_PAGE = /^(?:html|body|:root|\.(?:k2b-ui|k2-ui|dark|k2b-dark))(?![\w-])/;

/** Whether a part above lets the browser skip a rule where the part is missing: one class, id or attribute of its place. */
const isPlace = (compound: string): boolean => {
  if (HOLDS_PAGE.test(compound)) return false;
  if (/[.#[]/.test(withoutFunctions(compound))) return true;
  return listsIn(compound).some(({ not, selectors }) => !not && selectors.length === 1 && isPlace(compounds(selectors[0]!).at(-1) ?? "*"));
};

/**
 * Whether a rule makes a small change style more than its own place, at any depth of its selector. `placed` is for a
 * selector inside another one: whether a name outside already finds its place. What stands above inside it does not.
 */
export const isPageWide = (selector: string, placed?: boolean): boolean =>
  splitTopLevel(selector, ",").some((single) => {
    const parts = partsOf(single);
    return parts.some(({ compound, combinator }, index) => {
      // The browser goes from the last part to the first.
      const found =
        placed ||
        parts.slice(index).some((part) => hasName(part.compound)) ||
        (placed === undefined &&
          parts.slice(0, index).some((part, at) => /[ >]/.test(parts[at + 1]!.combinator) && isPlace(part.compound)));
      const before = parts[index - 1]?.compound;
      if (before !== undefined && /[+~]/.test(combinator)) {
        if (!found) return true;
        if (!hasName(before) && (isAnything(compound) || isAnything(parts.at(-1)!.compound))) return true;
      }
      if (!hasName(compound) && parts.slice(0, index).some((part) => /\[class(?:[~*^$|]?=|\])/.test(part.compound))) return true;
      return listsIn(compound).some(({ selectors }) => selectors.some((inner) => isPageWide(inner, found)));
    });
  });

export const rule: Rule = {
  name: "css-page-wide-rules",
  description: "No stylesheet of every page has a rule that makes a small change style the whole page or a whole list again",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const folder of PAGE_WIDE_STYLES) {
      for (const file of listFiles(join(workspaceRoot, folder), /\.css$/)) {
        const path = relative(workspaceRoot, file);
        for (const { selector, line } of cssSelectors(readFileSync(file, "utf8"))) {
          if (!isPageWide(selector) || [...EXCEPTIONS].some((entry) => `${path}:${selector}`.startsWith(entry))) continue;
          findings.push({
            file: path,
            line,
            message: `\`${selector}\` makes a small change style the whole page or a whole list again. Put the space on the parent (\`gap\`), or ask the child for its own place: \`> :not(:first-child)\`, and \`:not(:nth-child(1 of :not([hidden])))\` when hidden children must not count. With \`+\` or \`~\`, name one class on the part after it or on an element above. Write \`.a *\` instead of \`[class~="a"] *\`.`,
          });
        }
      }
    }
    return findings;
  },
};
