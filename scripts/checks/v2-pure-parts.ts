import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/** The binding a property assignment or `Object.assign(…)` statement writes to (`Pane` of `Pane.Split = …`). */
const written = (expression: ts.Expression): ts.Identifier | undefined => {
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    let target = expression.left;
    while (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) target = target.expression;
    return target !== expression.left && ts.isIdentifier(target) ? target : undefined;
  }
  if (
    ts.isCallExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.getText() === "Object.assign" &&
    expression.arguments[0] !== undefined &&
    ts.isIdentifier(expression.arguments[0])
  )
    return expression.arguments[0];
  return undefined;
};

/** The names a module declares at its top: its consts, lets, functions and classes. */
const declared = (sourceFile: ts.SourceFile) => {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) names.add(statement.name.text);
  }
  return names;
};

/**
 * A statement at a v2 module's top that writes onto one of its own bindings (`Pane.Split = …`,
 * `Object.assign(Pane, { … })`) is a side effect: the bundler keeps the binding and all it reaches in every island
 * that loads the module, also where nothing renders it. `Pane.Split = …` put the column and its split into each island
 * with a `Workspace`, 14.6 KB (#6070). Give a part its members in one expression without side effects instead:
 * `export const Pane = /* @__PURE__ *\/ Object.assign(PaneColumn, { Split: PaneSplit })`.
 */
export const rule: Rule = {
  name: "v2-pure-parts",
  description: "A v2 module gives its parts their members without a side effect at its top",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const files = listFiles(join(workspaceRoot, "packages", "ui", "src", "v2"), /\.tsx?$/)
      .filter((file) => !isTestFile(file))
      .sort();
    for (const file of files) {
      const { sourceFile, findings: unparsed } = parseSource(file, readFileSync(file, "utf8"));
      findings.push(...unparsed);
      const own = declared(sourceFile);
      for (const statement of sourceFile.statements) {
        if (!ts.isExpressionStatement(statement)) continue;
        const target = written(statement.expression);
        if (!target || !own.has(target.text)) continue;
        findings.push({
          file,
          line: sourceFile.getLineAndCharacterOfPosition(statement.getStart(sourceFile)).line + 1,
          message: `this statement writes onto \`${target.text}\` at the module's top, so every island that loads the module keeps it; use \`export const ${target.text} = /* @__PURE__ */ Object.assign(…, { … })\`.`,
        });
      }
    }
    return findings;
  },
};
