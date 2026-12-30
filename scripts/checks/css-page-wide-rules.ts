import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { compounds, cssSelectors, matchesArguments, splitTopLevel, withoutFunctions } from "./css-has-scope";
import { listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * A browser notes for each rule which change can make it apply: a class, an id, an attribute or a tag that comes or
 * goes. For a rule with `+` or `~` that names none of them on either side (`> * + *`, `h2 + *`,
 * `> :not([hidden]) ~ :not([hidden])`), every element counts. Whenever any element comes or goes, the browser then
 * styles all elements after it again, with everything inside them. One such rule in a stylesheet of every page is enough,
 * and removing one of two changes nothing (#6986). `.a + :not(.b)` does the same although it names its left side. An
 * attribute selector on `class` in front of a part without a class (`[class~="a"] *`, `[class~="a"] span`) is as wide:
 * every class that changes, on any element, styles all of these below that element again.
 */

/** The folders whose stylesheets `global.css` brings to every page. */
const PAGE_WIDE_STYLES = ["packages/cloud/src/styles", "packages/ui/src/styles", "packages/ui/src/v2"];

/** Exceptions, each with its reason in a comment beside it: `file:selector start`. */
const EXCEPTIONS = new Set<string>([]);

/** Each part of one selector with the combinator before it. */
const partsOf = (selector: string): { compound: string; combinator: string }[] => {
  let rest = selector.trim();
  return compounds(selector).map((compound) => {
    const at = rest.indexOf(compound);
    const combinator = rest.slice(0, at).trim() || " ";
    rest = rest.slice(at + compound.length);
    return { compound, combinator };
  });
};

/** The selector lists inside a part. A rule depends on what `:not()` leaves out as much as on what `:is()` asks for. */
const listsIn = (compound: string): string[] =>
  [...compound.matchAll(/:(?:is|where|not)\(/g)].flatMap((match) =>
    matchesArguments(`:is(${compound.slice(match.index + match[0].length)}`).slice(0, 1),
  );

/** Whether a part names a class, an id or an attribute. */
const hasName = (compound: string): boolean =>
  /[.#[]/.test(withoutFunctions(compound)) ||
  matchesArguments(compound).some((list) => splitTopLevel(list, ",").every((selector) => hasName(compounds(selector).at(-1) ?? "")));

/** Whether a part names not even a tag: `*`, `:not([hidden])`. */
const isAnything = (compound: string): boolean =>
  !hasName(compound) &&
  !/^[a-zA-Z]/.test(withoutFunctions(compound)) &&
  !matchesArguments(compound).some((list) => splitTopLevel(list, ",").every((selector) => !isAnything(compounds(selector).at(-1) ?? "*")));

/** Whether a rule depends on every element of a page, at any depth of its selector. */
export const dependsOnEveryElement = (selector: string): boolean =>
  splitTopLevel(selector, ",").some((single) => {
    const parts = partsOf(single);
    return parts.some(({ compound, combinator }, index) => {
      const before = parts[index - 1]?.compound;
      if (before !== undefined && /[+~]/.test(combinator) && isAnything(compound) && !hasName(before)) return true;
      if (combinator === "+" && isAnything(compound) && /:not\([^)]*[.#]/.test(compound)) return true;
      if (!hasName(compound) && parts.slice(0, index).some((part) => /\[class[~*^$|]?=/.test(part.compound))) return true;
      return listsIn(compound).some(dependsOnEveryElement);
    });
  });

export const rule: Rule = {
  name: "css-page-wide-rules",
  description: "No stylesheet of every page has a rule that depends on every element, so a small change styles only its own place",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const folder of PAGE_WIDE_STYLES) {
      for (const file of listFiles(join(workspaceRoot, folder), /\.css$/)) {
        const path = relative(workspaceRoot, file);
        for (const { selector, line } of cssSelectors(readFileSync(file, "utf8"))) {
          if (!dependsOnEveryElement(selector) || [...EXCEPTIONS].some((entry) => `${path}:${selector}`.startsWith(entry))) continue;
          findings.push({
            file: path,
            line,
            message: `\`${selector}\` depends on every element: each one that comes or goes styles the page after it again. Put the space on the parent (\`gap\`), or ask the child for its own place: \`> :not(:first-child)\`, and \`:not(:nth-child(1 of :not([hidden])))\` when hidden children must not count. A class on one side of \`+\` or \`~\` helps too, and \`.a *\` instead of \`[class~="a"] *\`.`,
          });
        }
      }
    }
    return findings;
  },
};
