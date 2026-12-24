import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * A `Lookup` keeps its whole list open where it stands. In a form that list takes the height of six fields and moves
 * everything below it, so a form chooses with the searching `Select`: one line, and its list opens over the page.
 *
 * A form here is a `Field`, a `Setting`, a native `form`, or a `Dialog` whose foot sends something (a primary or a
 * submit button). A surface that opens for the search alone keeps the `Lookup`: the content of a `Popover`, and a
 * dialog in which the choice itself is the answer. The rule follows a helper or a component to its uses in the same
 * file; it does not follow it into another file.
 */

/** Tags whose content is a form, by the name before the dot (`Field.Row` counts as `Field`). */
const FORMS = new Set(["Field", "Setting", "form"]);
/** Attributes whose content stands where the element itself stands; every other one is a place of its own. */
const IN_PLACE = new Set(["children", "fallback"]);

const tagOf = (node: ts.JsxElement | ts.JsxSelfClosingElement) =>
  (ts.isJsxElement(node) ? node.openingElement.tagName : node.tagName).getText();
const attributeOf = (node: ts.JsxElement, name: string) =>
  node.openingElement.attributes.properties.find(
    (property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && property.name.getText() === name,
  );

/** Whether a dialog's foot sends the dialog: a primary button, or one that submits. */
const sends = (dialog: ts.JsxElement) => {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText();
      const value = node.initializer.getText();
      if ((name === "variant" && value.includes('"primary"')) || (name === "type" && value.includes('"submit"'))) found = true;
    }
    if (!found) ts.forEachChild(node, visit);
  };
  const foot = attributeOf(dialog, "foot");
  if (foot) visit(foot);
  return found;
};

/** The names under which a file imports `Lookup` from `@k2b/ui`. */
const lookupNames = (sourceFile: ts.SourceFile) => {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!/^@k2b\/ui(?:\/|$)/.test(statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const { name, propertyName } of bindings.elements) if ((propertyName ?? name).text === "Lookup") names.add(name.text);
  }
  return names;
};

/** Where the name of a helper or a component is drawn: `<Name …>`, `name(…)` or `{name}`. */
const drawnAt = (sourceFile: ts.SourceFile, name: string) => {
  const places: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name) {
      const { parent } = node;
      if (ts.isJsxOpeningElement(parent) && parent.tagName === node) places.push(parent.parent);
      else if (ts.isJsxSelfClosingElement(parent) && parent.tagName === node) places.push(parent);
      else if ((ts.isCallExpression(parent) || ts.isJsxExpression(parent)) && parent.expression === node) places.push(parent);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return places;
};

/** The form around a node, as its tag, or nothing where a list may stay open. */
const formAround = (sourceFile: ts.SourceFile, node: ts.Node, seen = new Set<string>()): string | undefined => {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isJsxAttribute(at) && !IN_PLACE.has(at.name.getText())) return undefined;
    if (ts.isJsxElement(at)) {
      const tag = tagOf(at);
      if (FORMS.has(tag.split(".")[0] ?? tag)) return tag;
      if (tag === "Dialog") return sends(at) ? tag : undefined;
    }
    const name =
      (ts.isVariableDeclaration(at) || ts.isFunctionDeclaration(at)) && at.name && ts.isIdentifier(at.name) ? at.name.text : undefined;
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const places = drawnAt(sourceFile, name);
    for (const place of places) {
      const form = formAround(sourceFile, place, seen);
      if (form) return form;
    }
    // its uses say where it stands; only a name that is never drawn here stands where it is written
    if (places.length) return undefined;
  }
  return undefined;
};

export const rule: Rule = {
  name: "lookup-in-form",
  description: "Forms choose with the searching Select; a Lookup keeps its list open and stays in popovers and picker dialogs",
  run: async ({ workspaceRoot }) => {
    const sourceRoots = [...packageRoots, ...siteRoots, "apps/cloud/docs/src"].map((dir) => join(workspaceRoot, dir));
    const findings: Finding[] = [];
    for (const file of sourceRoots.flatMap((root) => listFiles(root, /\.tsx$/)).sort()) {
      // fixtures under test/ show a component alone and in every state, also in the wrong place
      if (isTestFile(file) || /[\\/]test[\\/]/.test(file.slice(workspaceRoot.length))) continue;
      const source = readFileSync(file, "utf8");
      if (!source.includes("Lookup")) continue;
      const { sourceFile, findings: unparsed } = parseSource(file, source);
      const names = lookupNames(sourceFile);
      if (names.size === 0) continue;
      findings.push(...unparsed);
      const visit = (node: ts.Node): void => {
        if ((ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) && names.has(tagOf(node))) {
          const form = formAround(sourceFile, node);
          if (form) {
            findings.push({
              file,
              line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
              message: `<Lookup> in a <${form}> keeps its whole list open between the fields: use <Select load={…} placeholder="…">, with multiple for several values.`,
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
    return findings;
  },
};
