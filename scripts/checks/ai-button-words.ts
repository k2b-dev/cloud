import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

const BUTTONS = new Set(["Button", "ButtonLink"]);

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

/** Why the words name the assistant or AI, or undefined when they are its verb alone. */
const namesAssistant = (node: ts.Node): string | undefined => {
  if (
    (ts.isJsxText(node) ||
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)) &&
    /\b(?:Gustav|KI|AI)\b/.test(node.text)
  )
    return `the words "${node.text.trim()}"`;
  if (ts.isIdentifier(node) && /gustav|(?:with|mit)(?:ai|ki)(?![a-z])/i.test(node.text)) return `the message ${node.text}`;
  // a message made with the assistant's name, such as `editWith({ name: panel().label })`
  if (ts.isCallExpression(node))
    for (const argument of node.arguments)
      if (ts.isObjectLiteralExpression(argument) && argument.properties.some((property) => property.name?.getText() === "name"))
        return `the message ${node.expression.getText()}({ name })`;
  let found: string | undefined;
  ts.forEachChild(node, (child) => {
    found ??= namesAssistant(child);
  });
  return found;
};

/**
 * The assistant's plum button already says it is the assistant, so its words are the verb alone ("Untersuchen", not
 * "Mit Gustav klären", "Formulieren", not "Mit KI schreiben"): people learn that the plum sparkle means the assistant
 * or AI. Its `label` (or `aria-label`) may still name them after the verb for assistive technology ("Bearbeiten mit
 * Gustav", "Formulieren mit KI"); only the visible words are checked.
 */
export const rule: Rule = {
  name: "ai-button-words",
  description: "the assistant's plum button shows its verb alone, never the assistant's name or AI",
  run: async ({ workspaceRoot }) => {
    const roots = [join(workspaceRoot, "packages"), join(workspaceRoot, "docs-site", "src")];
    const findings: Finding[] = [];
    for (const file of roots.flatMap((root) => listFiles(root, /\.tsx$/)).sort()) {
      if (isTestFile(file)) continue;
      const source = readFileSync(file, "utf8");
      if (!source.includes("Button")) continue;
      const { sourceFile, findings: unparsed } = parseSource(file, source);
      findings.push(...unparsed);
      const visit = (node: ts.Node): void => {
        if (ts.isJsxElement(node) && BUTTONS.has(node.openingElement.tagName.getText()) && isPlum(node.openingElement.attributes)) {
          const why = node.children.map(namesAssistant).find((reason) => reason !== undefined);
          if (why)
            findings.push({
              file,
              line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
              message: `The assistant's plum button shows ${why}: its words are the verb alone ("Untersuchen"); name the assistant or AI in \`label\` after the verb if assistive technology needs it.`,
            });
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
    return findings;
  },
};
