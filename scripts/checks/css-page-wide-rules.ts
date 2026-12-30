import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { compounds, cssSelectors, matchesArguments, PAGE_ANCHOR, splitTopLevel, withoutFunctions } from "./css-has-scope";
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
 * - No name after `+` or `~`: `.a + *`, `.a + :not(.b)`, `.a ~ :not([data-b])`, `.a + div`. The browser tries such a
 *   rule on every element, so every list of the page counts as one whose rows have a `+` rule. A name above does not
 *   help the lists inside that element, and `.shell > .main ~ *` stands above the whole page. `:where(.shell > *)` as
 *   the part after `+` or `~` does help: the browser asks for the parent before it looks at what stands beside.
 * - `[class~="a"] *` and `[class~="a"] span`: each class that changes, on any element, styles all of these below it.
 *
 * Not refused, because pages hold many of them: a tag on both sides (`span + span`), and a tag after `+` below a part
 * of the page (`.list .a + button`). The browser tries them only on such tags. A list whose rows are such tags then
 * counts as one whose rows have a `+` rule.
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

type List = {
  /** Only `:is()` and `:where()` say what the part itself is. */
  names: boolean;
  /** `:nth-child(… of …)` and a `:has()` that looks at any depth ask other elements than the part itself. */
  others: (selector: string) => boolean;
  selectors: string[];
};

/** The selectors inside each pseudo-class of a part that takes some, one level deep. */
const listsIn = (compound: string): List[] => {
  const lists: List[] = [];
  let depth = 0;
  for (let index = 0; index < compound.length; index++) {
    if (compound[index] === "(" && depth++ === 0) {
      const name = /:(is|where|not|has|nth-child|nth-last-child)$/i.exec(compound.slice(0, index))?.[1]?.toLowerCase();
      const [argument = ""] = matchesArguments(`:is${compound.slice(index)}`);
      const list = name?.startsWith("nth-") ? /^[^(]*?\sof\s+(.*)$/is.exec(argument)?.[1] : argument;
      if (name && list) {
        lists.push({
          names: name === "is" || name === "where",
          others: (selector) => name.startsWith("nth-") || (name === "has" && !/^\s*[>+~]/.test(selector)),
          selectors: splitTopLevel(list, ","),
        });
      }
    }
    if (compound[index] === ")") depth--;
  }
  return lists;
};

/** Whether every selector of an `:is()` or `:where()` of a part ends like this. */
const everyEnd = (compound: string, like: (end: Part, parent: Part | undefined) => boolean): boolean =>
  listsIn(compound).some(
    ({ names, selectors }) =>
      names &&
      selectors.every((selector) => {
        const parts = partsOf(selector);
        return parts.length > 0 && like(parts.at(-1)!, parts.at(-2));
      }),
  );

/** Whether a part names a class, an id or an attribute. What `:not()` leaves out is no name. */
const hasName = (compound: string): boolean =>
  /[.#[]/.test(withoutFunctions(compound)) || everyEnd(compound, (end) => hasName(end.compound));

/** Whether a part names its parent, as `:where(.shell > *)` does. */
const hasParent = (compound: string): boolean =>
  everyEnd(
    compound,
    (end, parent) => hasName(end.compound) || (end.combinator === ">" && parent !== undefined && hasName(parent.compound)),
  );

/** Whether a part names not even a tag: `*`, `:not([hidden])`. */
const isAnything = (compound: string): boolean =>
  !hasName(compound) && !/^[a-zA-Z]/.test(withoutFunctions(compound)) && !everyEnd(compound, (end) => !isAnything(end.compound));

/** Whether a part above keeps a rule for a tag inside a part of the page: one class, id or attribute of its own. */
const isPlace = (compound: string): boolean => {
  const own = withoutFunctions(compound).split(/(?=[.#[:])/);
  if (own.some((name) => PAGE_ANCHOR.test(name))) return false;
  if (own.some((name) => /^[.#[]/.test(name))) return true;
  return listsIn(compound).some(
    ({ names, selectors }) => names && selectors.length === 1 && isPlace(compounds(selectors[0]!).at(-1) ?? "*"),
  );
};

/**
 * Whether a rule makes a small change style more than its own place, at any depth of its selector. `placed` is for a
 * selector inside another one: whether a name outside already finds its place. What stands above inside it does not.
 */
export const isPageWide = (selector: string, placed?: boolean): boolean =>
  splitTopLevel(selector, ",").some((single) => {
    const parts = partsOf(single);
    const last = parts.at(-1)!.compound;
    return parts.some(({ compound, combinator }, index) => {
      // The browser goes from the last part to the first.
      const after = parts.slice(index);
      const found =
        placed ||
        after.some((part) => hasName(part.compound)) ||
        (placed === undefined &&
          !isAnything(last) &&
          parts.slice(0, index).some((part, at) => /[ >]/.test(parts[at + 1]!.combinator) && isPlace(part.compound)));
      const before = parts[index - 1]?.compound;
      if (before !== undefined && /[+~]/.test(combinator)) {
        if (!found && !after.some((part) => hasParent(part.compound))) return true;
        if (!hasName(before) && (isAnything(compound) || isAnything(last))) return true;
      }
      if (!hasName(compound) && parts.slice(0, index).some((part) => /\[class(?:[~*^$|]?=|\])/.test(part.compound))) return true;
      return listsIn(compound).some(({ others, selectors }) => selectors.some((inner) => isPageWide(inner, found && !others(inner))));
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
            message: `\`${selector}\` makes a small change style the whole page or a whole list again. Put the space on the parent (\`gap\`), or ask the child for its own place: \`> :not(:first-child)\`, and \`:not(:nth-child(1 of :not([hidden])))\` when hidden children must not count. With \`+\` or \`~\`, name one class on the part after it, or its parent: \`.list > .a + :where(.list > *)\`. Write \`.a *\` instead of \`[class~="a"] *\`.`,
          });
        }
      }
    }
    return findings;
  },
};
