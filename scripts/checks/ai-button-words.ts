import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

const BUTTONS = new Set(["Button", "ButtonLink"]);
/** Words that name the assistant or AI on a button: its name, the word "Assistent"/"Assistant", "KI"/"AI". */
const NAMES = /\b(?:Gustav|KI|AI|[Aa]ssist(?:ent|ant)(?:en|in|s)?)\b/;
/** Message keys that name the assistant or AI, such as `codeCreateWithGustav` or `writeWithAi`. */
const NAMED_KEYS = /gustav|(?:with|mit)(?:ai|ki)(?![a-z])/i;
/** Properties of an action object that make its button plum: `variant: "ai"` or `filled: true`. */
const PLUM_FLAGS = new Set(["variant", "filled"]);

/** A string attribute's literal value, such as `variant="ai"`; undefined for an expression or a missing attribute. */
const literal = (attributes: ts.JsxAttributes, name: string): string | undefined => {
  for (const property of attributes.properties) {
    if (!ts.isJsxAttribute(property) || property.name.getText() !== name) continue;
    const value = property.initializer;
    if (value && ts.isStringLiteral(value)) return value.text;
    if (value && ts.isJsxExpression(value) && value.expression && ts.isStringLiteralLike(value.expression)) return value.expression.text;
  }
  return undefined;
};

/**
 * The assistant's plum button: `variant="ai"`, or a filled primary with the assistant's sparkle in a plum scope (the
 * head deed of a Code project, the create action of the Assistant's Code list).
 */
const isPlum = (attributes: ts.JsxAttributes): boolean => {
  const variant = literal(attributes, "variant");
  return variant === "ai" || (variant === "primary" && literal(attributes, "icon") === "sparkles");
};

/** A plum flag's value in an action: `"ai"` for `variant`, `true` for `filled`. */
const plumValue = (flag: string, value: ts.Expression): boolean =>
  flag === "variant" ? ts.isStringLiteralLike(value) && value.text === "ai" : value.kind === ts.SyntaxKind.TrueKeyword;

/** The texts of every message key in the catalogs (`i18n.define`) a file imports by a relative path. */
const importedCatalogs = (file: string, sourceFile: ts.SourceFile): Map<string, string[]> => {
  const texts = new Map<string, string[]>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith(".")) continue;
    const base = resolve(dirname(file), specifier);
    const path = [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find(existsSync);
    if (!path) continue;
    const source = readFileSync(path, "utf8");
    if (!source.includes("i18n.define")) continue;
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
        let value: ts.Node = node.initializer;
        if (ts.isArrowFunction(value) && !ts.isBlock(value.body)) value = value.body;
        if (ts.isStringLiteralLike(value) || ts.isTemplateExpression(value))
          texts.set(node.name.text, [...(texts.get(node.name.text) ?? []), value.getText()]);
      }
      ts.forEachChild(node, visit);
    };
    visit(parseSource(path, source).sourceFile);
  }
  return texts;
};

/** Why the words name the assistant, or undefined when they are its verb alone. */
const namesAssistant = (node: ts.Node, catalogs: Map<string, string[]>): string | undefined => {
  if (
    (ts.isJsxText(node) ||
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)) &&
    NAMES.test(node.text)
  )
    return `the words "${node.text.trim()}"`;
  if (ts.isIdentifier(node) && NAMED_KEYS.test(node.text)) return `the message ${node.text}`;
  // a message of an imported catalog whose words name the assistant, such as `t.rework` ("Gustav überarbeiten lassen")
  if (ts.isPropertyAccessExpression(node)) {
    const text = catalogs.get(node.name.text)?.find((words) => NAMES.test(words));
    if (text) return `the message ${node.name.text} (${text})`;
  }
  // a message made with the assistant's name, such as `editWith({ name: panel().label })`
  if (ts.isCallExpression(node))
    for (const argument of node.arguments)
      if (ts.isObjectLiteralExpression(argument) && argument.properties.some((property) => property.name?.getText() === "name"))
        return `the message ${node.expression.getText()}({ name })`;
  let found: string | undefined;
  ts.forEachChild(node, (child) => {
    found ??= namesAssistant(child, catalogs);
  });
  return found;
};

/**
 * A local action maker, such as `const action = (id, label, filled = false) => ({ id, label, filled })`: the
 * positions of its `label` and of its plum flag.
 */
type Maker = { label: number; flag: number; name: string };
const makers = (sourceFile: ts.SourceFile): Map<string, Maker> => {
  const found = new Map<string, Maker>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isArrowFunction(node.initializer)) {
      const fn = node.initializer;
      let body: ts.Node = fn.body;
      while (ts.isParenthesizedExpression(body)) body = body.expression;
      const names = fn.parameters.map((parameter) => parameter.name.getText());
      const flag = names.findIndex((name) => PLUM_FLAGS.has(name));
      const label = names.indexOf("label");
      if (ts.isObjectLiteralExpression(body) && flag >= 0 && label >= 0) found.set(node.name.text, { label, flag, name: names[flag]! });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
};

/**
 * The assistant's plum button already says it is the assistant, so its words are the verb alone ("Untersuchen", not
 * "Mit Gustav klären", "Formulieren", not "Mit KI schreiben"): people learn that the plum sparkle means the assistant
 * or AI. Its `label` (or `aria-label`) may still name them after the verb for assistive technology ("Bearbeiten mit
 * Gustav", "Formulieren mit KI"); only the visible words are checked.
 *
 * The words come from a plum button's children, from an action object that makes its button plum
 * (`{ label, variant: "ai" }`, `{ label, filled: true }`), or from a local maker of such objects
 * (`action("rework", t.rework, true)`). A message is followed into the catalogs the file imports.
 */
export const rule: Rule = {
  name: "ai-button-words",
  description: "the assistant's plum button shows its verb alone, never the assistant's name or AI",
  run: async ({ workspaceRoot }) => {
    const roots = [...packageRoots, "apps/cloud/docs/src"].map((dir) => join(workspaceRoot, dir));
    const findings: Finding[] = [];
    for (const file of roots.flatMap((root) => listFiles(root, /\.tsx?$/)).sort()) {
      if (isTestFile(file) || file.endsWith(".d.ts")) continue;
      const source = readFileSync(file, "utf8");
      if (!/Button|"ai"|filled/.test(source)) continue;
      const { sourceFile, findings: unparsed } = parseSource(file, source);
      findings.push(...unparsed);
      const catalogs = importedCatalogs(file, sourceFile);
      const local = makers(sourceFile);
      const report = (node: ts.Node, why: string | undefined) => {
        if (why)
          findings.push({
            file,
            line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
            message: `The assistant's plum button shows ${why}: its words are the verb alone ("Untersuchen"); name the assistant or AI in \`label\` after the verb if assistive technology needs it.`,
          });
      };
      const visit = (node: ts.Node): void => {
        if (ts.isJsxElement(node) && BUTTONS.has(node.openingElement.tagName.getText()) && isPlum(node.openingElement.attributes))
          report(
            node,
            node.children.map((child) => namesAssistant(child, catalogs)).find((reason) => reason !== undefined),
          );
        if (ts.isObjectLiteralExpression(node)) {
          const property = (name: string) =>
            node.properties.find((entry): entry is ts.PropertyAssignment => ts.isPropertyAssignment(entry) && entry.name.getText() === name)
              ?.initializer;
          const label = property("label");
          if (label && [...PLUM_FLAGS].some((flag) => property(flag) && plumValue(flag, property(flag)!)))
            report(node, namesAssistant(label, catalogs));
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          const maker = local.get(node.expression.text);
          const flag = maker && node.arguments[maker.flag];
          const label = maker && node.arguments[maker.label];
          if (maker && flag && label && plumValue(maker.name, flag)) report(node, namesAssistant(label, catalogs));
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
    return findings;
  },
};
