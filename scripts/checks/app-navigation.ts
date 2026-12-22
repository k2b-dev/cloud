import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { httpAppIds } from "../workspace";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const inShell = /^\/(?:app\/[^/]+|admin(?:\/[^/]+)?|me|code|tools)$/;

function pageScopes(app: ts.ObjectLiteralExpression, report: (node: ts.Node, message: string) => void) {
  const prop = (name: string) =>
    app.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === name)?.initializer;
  const routes = prop("routes");
  const swap = prop("pageSwap");
  if (!routes || !ts.isArrayLiteralExpression(routes) || swap?.kind === ts.SyntaxKind.TrueKeyword) return;
  const scopes = swap && ts.isArrayLiteralExpression(swap) ? swap.elements.filter(ts.isStringLiteralLike).map((s) => s.text) : [];
  for (const route of routes.elements) {
    if (!ts.isStringLiteralLike(route) || !inShell.test(route.text)) continue;
    if (!scopes.some((scope) => route.text === scope || route.text.startsWith(`${scope}/`))) {
      report(route, `${route.text} is a built-in Cloud page prefix. Include it in pageSwap and protect unsaved inputs.`);
    }
  }
}

/** Recognize hand-written routing on inline anchors without banning analytics, drag or download handlers. */
function interceptsAnchor(attribute: ts.JsxAttribute) {
  if (attribute.name.getText() !== "onClick" || !attribute.initializer) return false;
  const tag = attribute.parent.parent;
  if (
    tag.tagName.getText() !== "a" ||
    tag.attributes.properties.some((prop) => ts.isJsxAttribute(prop) && prop.name.getText() === "download")
  )
    return false;
  let modifier = false;
  let cancels = false;
  const inspect = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && /^(?:ctrl|meta|shift|alt)Key$/.test(node.name.text)) modifier = true;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "preventDefault")
      cancels = true;
    ts.forEachChild(node, inspect);
  };
  inspect(attribute.initializer);
  return modifier && cancels;
}

/** Built-in web pages share the shell's history owner. Auth and standalone PWAs own their documents. */
export const rule: Rule = {
  name: "app-navigation",
  description: "Built-in Cloud pages use pageSwap and @k2b/ssr/nav for URL changes",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const id of httpAppIds(workspaceRoot)) {
      if (id === "pwa") continue;
      const src = join(workspaceRoot, "packages", id, "src");
      const config = join(src, "config.ts");
      for (const file of listFiles(src, sourceFilePattern)) {
        if (
          isTestFile(file) ||
          /(?:^|\/)(?:auth|pwa|fixtures|test)\//.test(relative(src, file)) ||
          /\.(?:test-|browser-|fixture\.)/.test(relative(src, file))
        )
          continue;
        const source = readFileSync(file, "utf8");
        if (file !== config && !/pushState|replaceState|popstate|location|preventDefault/.test(source)) continue;
        const parsed = parseSource(file, source);
        findings.push(...parsed.findings);
        const { sourceFile } = parsed;
        const report = (node: ts.Node, message: string) =>
          findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1, message });
        const visit = (node: ts.Node) => {
          if (ts.isJsxAttribute(node) && interceptsAnchor(node))
            report(node, "Use a Link with onNavigate so SSR handles modified clicks, pending state and cancellation.");
          if (ts.isCallExpression(node)) {
            const method = node.expression.getText();
            const [first] = node.arguments;
            if (file === config && method === "defineApp" && first && ts.isObjectLiteralExpression(first)) pageScopes(first, report);
            // Metadata like a column's saved scroll offset does not change the URL.
            if (/^(?:(?:window|globalThis)\.)?history\.(?:pushState|replaceState)$/.test(method) && node.arguments.length >= 3)
              report(node, "Use @k2b/ssr/nav to change the URL after the view is ready.");
            if (
              /^(?:(?:window|globalThis)\.)?addEventListener$/.test(method) &&
              first &&
              ts.isStringLiteralLike(first) &&
              first.text === "popstate"
            )
              report(node, "Use listenPopState from @k2b/ssr/nav so the island handles only its own history entries.");
            if (/^(?:(?:window|document|globalThis)\.|(?:window\.)?(?:parent|top)\??\.)?location\.(?:assign|replace)$/.test(method))
              report(node, "Use swapPage for an app page or documentNavigate for a document boundary.");
          }
          if (
            ts.isBinaryExpression(node) &&
            node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            /^(?:(?:window|document|globalThis|(?:window\.)?(?:parent|top))\.location(?:\.href)?|location\.href)$/.test(node.left.getText())
          )
            report(node, "Use swapPage for an app page or documentNavigate for a document boundary.");
          ts.forEachChild(node, visit);
        };
        visit(sourceFile);
      }
    }
    return findings;
  },
};
