import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { inPackageFolder, packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Rule } from "./rule";

/**
 * An empty or failed place in an app is quiet: a motif, one sentence and at most one underlined action. This rule finds
 * a `title` on `Empty`, `Failed` and `Placeholder`, and in the `empty` object of a table or a list. A `Placeholder`
 * that loads may keep its title. `@k2b/ui` keeps the property for other projects.
 *
 * `PAGES` lists the files whose state is a whole page without a heading of its own; there the title is the page's
 * heading. The rule has no baseline: a new place says everything in its sentence.
 */
export type QuietStateFinding = { file: string; line: number; message: string };
const LIBRARIES = /^packages\/(?:ui|editor|ssr|stdlib)\//;
const STATE = /^(?:Empty|Failed|Placeholder)$/;

/** Whole pages without a heading of their own. */
export const PAGES = new Set([
  // "Page not found" and every other failed page in the installed app
  "packages/cloud/src/ssr/PageError.tsx",
  // the page an administrator area shows to a person without the right
  "apps/cloud/services/core/src/pages/admin/code/NoAccessScreen.tsx",
  // the start of the installed app when the account is blocked or the server is out of reach
  "apps/cloud/services/pwa/src/frontend/start.page.tsx",
  // the gates before Cloud Login opens: remove the old PIN, reset the app, pair again
  "apps/cloud/pwas/pwa-auth/src/App.tsx",
]);

const inScope = (file: string) =>
  (inPackageFolder(file, "src") || /^(?:apps\/cloud\/pwas\/[^/]+|apps\/notes)\/src\//.test(file)) &&
  file.endsWith(".tsx") &&
  !LIBRARIES.test(file) &&
  !PAGES.has(file) &&
  !isTestFile(file) &&
  !/\.browser-(?:harness|fixture)\.|\.fixture\.|(?:^|\/)(?:dist|__tests__|test|tests)\//.test(file);

const MESSAGE = (what: string) =>
  `${what} has a title. An empty or failed place is a motif, one sentence and at most one underlined action: say everything in the sentence.`;

const attribute = (opening: ts.JsxOpeningLikeElement, name: string) =>
  opening.attributes.properties.find((entry): entry is ts.JsxAttribute => ts.isJsxAttribute(entry) && entry.name.getText() === name);

export const checkQuietStateSource = (file: string, source: string): QuietStateFinding[] => {
  if (!inScope(file)) return [];
  const { sourceFile, findings: unparsed } = parseSource(file, source);
  const findings: QuietStateFinding[] = unparsed.map(({ line = 1, message }) => ({ file, line, message }));
  const add = (node: ts.Node, what: string) =>
    findings.push({
      file,
      line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
      message: MESSAGE(what),
    });
  /** Every object an `empty` attribute can hold, through conditions. */
  const objects = (part: ts.Node): void => {
    if (ts.isObjectLiteralExpression(part)) {
      const title = part.properties.find((entry) => entry.name?.getText() === "title");
      if (title) add(title, "empty");
    } else if (ts.isJsxExpression(part) || ts.isParenthesizedExpression(part)) part.expression && objects(part.expression);
    else if (ts.isConditionalExpression(part)) [part.whenTrue, part.whenFalse].forEach(objects);
    else if (ts.isBinaryExpression(part)) objects(part.right);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText();
      const title = STATE.test(name) && attribute(node, "title");
      if (title && !attribute(node, "state")?.initializer?.getText().includes('"loading"')) add(title, name);
    }
    if (ts.isJsxAttribute(node) && node.name.getText() === "empty" && node.initializer) objects(node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

export const rule: Rule = {
  name: "quiet-states",
  description: "Empty and failed places in the apps are a motif and one sentence, without a title",
  run: async ({ workspaceRoot }) =>
    [...packageRoots, ...siteRoots]
      .map((folder) => join(workspaceRoot, folder))
      .filter((folder) => existsSync(folder))
      .flatMap((folder) => listFiles(folder, /\.tsx$/))
      .sort()
      .flatMap((path) => {
        const file = relative(workspaceRoot, path);
        return inScope(file) ? checkQuietStateSource(file, readFileSync(path, "utf8")) : [];
      })
      .map(({ file, line, message }) => ({ file: join(workspaceRoot, file), line, message })),
};
