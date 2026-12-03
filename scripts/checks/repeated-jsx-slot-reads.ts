import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import type { Finding, Rule } from "./rule";

/**
 * A JSX prop is a getter: each read of `props.foot` makes the slot anew. A presence check that reads it and content
 * that reads it again (`<Show when={props.foot}>{props.foot}</Show>`, `props.foot && <div>{props.foot}</div>`, or the
 * same in a `? :`) make the slot twice; on the server the first copy takes hydration keys and writes nothing, so a
 * hydrating browser looks for nodes the server never sent (error class "Repeated JSX slot construction", #5378). The
 * fix reads the slot once through `children` (`resolveChildren`) and reads the result twice.
 *
 * The rule reads the sources of `@k2b/ui/v2` with the type checker and the compiler options of `packages/ui/tsconfig.json`,
 * and reports such a second read only where the prop is declared as a slot: its type names `JSX.Element`. A string, a
 * number, an object such as an `Action` or a DOM element's own property is safe to read twice and stays quiet. Tests
 * are skipped.
 */
const CONFIG = "packages/ui/tsconfig.json";
const SOURCES = "packages/ui/src/v2/";
const message =
  "reads a JSX slot in its presence check and again in its content, which makes the slot twice; read it once with `children` (resolveChildren) and use the result in both places";

type Found = { file: string; line: number; message: string };

/** `a.b` (or `a.b.c`) as text, for a property access whose start is an identifier. */
const accessText = (node: ts.Node): string | undefined =>
  ts.isPropertyAccessExpression(node) && (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression))
    ? node.getText()
    : undefined;

/** Every property access in a node, by its text; a nested function's own reads count as well (a callback child). */
const accesses = (node: ts.Node) => {
  const found = new Map<string, ts.PropertyAccessExpression[]>();
  const visit = (child: ts.Node) => {
    const text = accessText(child);
    if (text && ts.isPropertyAccessExpression(child)) found.set(text, [...(found.get(text) ?? []), child]);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
};

/** Every JSX slot read in a source file that a presence check and its content both make. */
export const repeatedSlotReads = (configPath: string, sourceRoot: string): Found[] => {
  const found: Found[] = [];
  const configErrors: ts.Diagnostic[] = [];
  const parsed = ts.getParsedCommandLineOfConfigFile(
    configPath,
    { noEmit: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => configErrors.push(diagnostic) },
  );
  for (const diagnostic of [...configErrors, ...(parsed?.errors ?? [])])
    found.push({
      file: configPath,
      line: 1,
      message: `cannot read the compiler options: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`,
    });
  if (!parsed) return found;
  const files = parsed.fileNames.filter((file) => file.startsWith(sourceRoot) && file.endsWith(".tsx") && !/\.test\.tsx$/.test(file));
  const program = ts.createProgram({ rootNames: files, options: parsed.options });
  const checker = program.getTypeChecker();

  // a prop declared as a slot: its declared type names `JSX.Element` (alone or in a union); a DOM element's own
  // property (`document.activeElement`) is a node, but reading it again makes nothing
  const holdsJsx = (access: ts.PropertyAccessExpression): boolean =>
    (checker.getSymbolAtLocation(access.name)?.declarations ?? []).some((declaration) => {
      const type = (ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration)) && declaration.type;
      if (!type) return false;
      let names = false;
      const visit = (node: ts.Node) => {
        // a render function (`(item) => JSX.Element`) makes nothing until it is called
        if (ts.isFunctionTypeNode(node)) return;
        if (ts.isTypeReferenceNode(node) && node.typeName.getText() === "JSX.Element") names = true;
        else ts.forEachChild(node, visit);
      };
      visit(type);
      return names;
    });

  const report = (check: ts.Node, content: ts.Node) => {
    const inContent = accesses(content);
    for (const [text, reads] of accesses(check)) {
      const again = inContent.get(text);
      if (!again) continue;
      if (!holdsJsx(reads[0]!)) continue;
      const file = again[0]!.getSourceFile();
      found.push({
        file: file.fileName,
        line: file.getLineAndCharacterOfPosition(again[0]!.getStart(file)).line + 1,
        message: `\`${text}\` ${message}`,
      });
    }
  };

  for (const file of program.getSourceFiles()) {
    if (!files.includes(file.fileName)) continue;
    const visit = (node: ts.Node) => {
      // <Show when={a.b}>…a.b…</Show>
      if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === "Show") {
        const when = node.openingElement.attributes.properties.find(
          (attribute): attribute is ts.JsxAttribute => ts.isJsxAttribute(attribute) && attribute.name.getText() === "when",
        );
        const expression = when?.initializer && ts.isJsxExpression(when.initializer) ? when.initializer.expression : undefined;
        if (expression) for (const child of node.children) report(expression, child);
      }
      // a.b && …a.b…
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) report(node.left, node.right);
      // a.b ? …a.b… : …a.b…
      if (ts.isConditionalExpression(node)) {
        report(node.condition, node.whenTrue);
        report(node.condition, node.whenFalse);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
};

export const rule: Rule = {
  name: "repeated-jsx-slot-reads",
  description: "No part of @k2b/ui/v2 reads a JSX slot in a presence check and again in its content (it would make the slot twice)",
  run: async ({ workspaceRoot }) => {
    const config = join(workspaceRoot, CONFIG);
    if (!existsSync(config)) return [];
    return repeatedSlotReads(config, join(workspaceRoot, SOURCES)).map(
      ({ file, line, message }): Finding => ({ file: relative(workspaceRoot, file), line, message }),
    );
  },
};
