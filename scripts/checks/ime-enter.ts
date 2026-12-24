import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { packageRoots, siteRoots } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * Enter that confirms an input method's characters (Japanese, Chinese, Korean and others) never submits, sends or
 * commits. A handler asks `isComposingKey(event)` from `@k2b/stdlib/browser`, which also knows Safari's Enter that ends
 * a composition with `isComposing` false and `keyCode` 229:
 *
 * - a function that compares a key with "Enter" reads no `isComposing` itself, because that alone misses Safari;
 * - a key handler on a text field (`input`, `textarea` or a v1/v2 text control) that compares a key with "Enter" calls
 *   `isComposingKey`. The handler is the attribute's own function or a function of the same file it names, and a
 *   function of the same file the handler calls; a name means the declaration of its own scope, as in the language.
 *
 * A key is compared with "Enter" (or "NumpadEnter") by `key === "Enter"` (or `!==`; of `event.key`, `event.code`, or a
 * name declared for one in its scope, such as `({ key: pressed })` or `const pressed = event.key`), a `case "Enter":`
 * of a switch on a key, or `[…, "Enter"].includes(key)`; any other "Enter" is a word.
 *
 * A handler elsewhere (a button, a row, a separator) never sees a composition, so it needs no check. A listener on an
 * element around the field, such as a form or a dialog, is not followed: guard it the same way.
 */
const TEXT_TAGS = new Set(["input", "textarea", "Input", "TextInput", "TextArea", "Textarea", "NumberInput", "TagsInput", "SearchInput"]);
const NO_TEXT_TYPES = new Set(["checkbox", "radio", "button", "submit", "reset", "hidden", "file", "range", "color", "image"]);
const KEY_ATTRIBUTES = new Set(["onKeyDown", "onkeydown", "on:keydown", "onKeyPress", "onkeypress"]);
const SKIP = /harness|fixture|browser-suite|\/test\/|\.client\.tsx$/;
const HELPER = "packages/stdlib/src/browser/keyboard.ts";

/** The function a node stands in, or undefined at the top of the file. */
const ownerFunction = (node: ts.Node): ts.Node | undefined => {
  for (let current = node.parent; current; current = current.parent) if (ts.isFunctionLike(current)) return current;
  return undefined;
};

const KEYS = new Set(["key", "code"]);
const ENTER = new Set(["Enter", "NumpadEnter"]);

/**
 * A key of an event: `event.key` or `event.code`, a `key` or `code` taken from it, or a name declared for one in its
 * scope, such as `({ key: pressed })` or `const pressed = event.key`.
 */
const isKey = (node: ts.Node): boolean => {
  const inner = ts.isParenthesizedExpression(node) ? node.expression : node;
  if (ts.isPropertyAccessExpression(inner)) return KEYS.has(inner.name.text);
  if (!ts.isIdentifier(inner)) return false;
  if (KEYS.has(inner.text)) return true;
  const declared = declarationOf(inner.text, inner);
  if (!declared || ts.isFunctionDeclaration(declared)) return false;
  const holder = declared.parent;
  if (ts.isBindingElement(holder))
    return holder.propertyName !== undefined && ts.isIdentifier(holder.propertyName) && KEYS.has(holder.propertyName.text);
  return (
    ts.isVariableDeclaration(holder) &&
    holder.initializer !== undefined &&
    ts.isPropertyAccessExpression(holder.initializer) &&
    KEYS.has(holder.initializer.name.text)
  );
};

const EQUALS = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** Whether an "Enter" compares a key: `key === "Enter"`, `case "Enter":` of a switch on a key, `["Enter"].includes(key)`. */
const comparesKey = (literal: ts.Node): boolean => {
  const parent = literal.parent;
  if (ts.isBinaryExpression(parent) && EQUALS.has(parent.operatorToken.kind))
    return isKey(parent.left === literal ? parent.right : parent.left);
  if (ts.isCaseClause(parent) && parent.expression === literal) return isKey(parent.parent.parent.expression);
  if (ts.isArrayLiteralExpression(parent)) {
    const access = parent.parent;
    const call = access.parent;
    return (
      ts.isPropertyAccessExpression(access) &&
      access.name.text === "includes" &&
      ts.isCallExpression(call) &&
      call.expression === access &&
      call.arguments.some(isKey)
    );
  }
  return false;
};

/** Whether a function itself (not a function inside it) compares a key with "Enter". */
const comparesEnter = (fn: ts.Node): boolean => {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isStringLiteralLike(node) && ENTER.has(node.text) && ownerFunction(node) === fn && comparesKey(node)) found = true;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(fn, visit);
  return found;
};

const callsHelper = (fn: ts.Node, sourceFile: ts.SourceFile) => /\bisComposingKey\s*\(/.test(fn.getText(sourceFile));

/** The name a binding (a name or a destructuring pattern) declares as `name`, if it declares it. */
const boundName = (binding: ts.BindingName, name: string): ts.Identifier | undefined => {
  if (ts.isIdentifier(binding)) return binding.text === name ? binding : undefined;
  for (const element of binding.elements) {
    const found = ts.isOmittedExpression(element) ? undefined : boundName(element.name, name);
    if (found) return found;
  }
  return undefined;
};

/**
 * Where `name` is declared for `use`, in its lexical scope: the nearest declaration of the name in a block, a case, a
 * function's parameters or the file around it. The declared name of a parameter or a variable (also destructured), or
 * a function declaration; undefined when there is none (an import, a global).
 */
const declarationOf = (name: string, use: ts.Node): ts.Identifier | ts.FunctionDeclaration | undefined => {
  for (let scope = use.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope))
      for (const parameter of scope.parameters) {
        const found = boundName(parameter.name, name);
        if (found) return found;
      }
    const statements =
      ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isModuleBlock(scope) || ts.isCaseClause(scope) || ts.isDefaultClause(scope)
        ? scope.statements
        : undefined;
    for (const statement of statements ?? []) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        const found = boundName(declaration.name, name);
        if (found) return found;
      }
    }
  }
  return undefined;
};

/** The function `name` stands for where `use` names it: its declaration in scope, if that is a function of the file. */
const resolveFunction = (name: string, use: ts.Node): ts.Node | undefined => {
  const declared = declarationOf(name, use);
  if (!declared || ts.isFunctionDeclaration(declared)) return declared;
  const value = ts.isVariableDeclaration(declared.parent) ? declared.parent.initializer : undefined;
  return value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) ? value : undefined;
};

/** The function an attribute's value names: its own arrow or function, or a function of the file in its scope. */
const handlerOf = (value: ts.Expression): ts.Node | undefined => {
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) return value;
  if (ts.isIdentifier(value)) return resolveFunction(value.text, value);
  return undefined;
};

export const checkSource = (file: string, source: string): Finding[] => {
  if (isTestFile(file) || SKIP.test(file) || file.endsWith(HELPER) || !source.includes("Enter")) return [];
  const { sourceFile, findings } = parseSource(file, source);
  const line = (node: ts.Node) => sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "isComposing" && ts.isIdentifier(node.expression)) {
      const fn = ownerFunction(node);
      if (fn && comparesEnter(fn))
        findings.push({
          file,
          line: line(node),
          message: `An Enter handler reads ${node.expression.text}.isComposing, which misses Safari's Enter that ends a composition (keyCode 229); use isComposingKey(${node.expression.text}) from @k2b/stdlib/browser.`,
        });
    }
    const element = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
    if (element && TEXT_TAGS.has(element.tagName.getText(sourceFile))) {
      const attributes = element.attributes.properties.filter(ts.isJsxAttribute);
      const type = attributes.find((attribute) => attribute.name.getText(sourceFile) === "type")?.initializer;
      const textField = !(type && ts.isStringLiteral(type) && NO_TEXT_TYPES.has(type.text));
      for (const attribute of attributes) {
        if (!textField || !KEY_ATTRIBUTES.has(attribute.name.getText(sourceFile))) continue;
        const value = attribute.initializer && ts.isJsxExpression(attribute.initializer) ? attribute.initializer.expression : undefined;
        const handler = value && handlerOf(value);
        if (!handler || callsHelper(handler, sourceFile)) continue;
        // the handler, and a function of the file it calls (`onKeyDown={(event) => { keys(event); … }}`)
        const called: ts.Node[] = [];
        const calls = (node: ts.Node): void => {
          if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
            const target = resolveFunction(node.expression.text, node.expression);
            if (target) called.push(target);
          }
          ts.forEachChild(node, calls);
        };
        calls(handler);
        // a function that reads `isComposing` itself is reported above
        const unguarded = [handler, ...called].find(
          (fn) => comparesEnter(fn) && !callsHelper(fn, sourceFile) && !/\.isComposing\b/.test(fn.getText(sourceFile)),
        );
        if (unguarded)
          findings.push({
            file,
            line: line(attribute),
            message:
              "An Enter handler on a text field must ignore the Enter that confirms an input method's characters: return early on isComposingKey(event) from @k2b/stdlib/browser.",
          });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

export const rule: Rule = {
  name: "ime-enter",
  description: "Enter handlers on text fields ignore an input method's composition through isComposingKey",
  run: async ({ workspaceRoot }) =>
    [...packageRoots, ...siteRoots, "apps/cloud/docs/src"]
      .flatMap((root) => listFiles(join(workspaceRoot, root), /\.tsx?$/))
      .sort()
      .flatMap((file) => checkSource(file, readFileSync(file, "utf8"))),
};
