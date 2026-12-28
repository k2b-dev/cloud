import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { httpAppIds, packageDir } from "../workspace";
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

/** Reviewed unload guards whose page swaps are vetoed in another file. */
const guardedElsewhere = new Set([
  // the draft session and the composer hold its page swaps
  "apps/cloud/services/mail/src/lib/draft-document-client.ts",
  // asks only until the page's code runs; from then on protectUnsavedInput in NotePreview and NoteEditor asks
  "apps/cloud/services/notebooks/src/frontend/[id]/_components/editor/early-input.ts",
]);

/** The function a listener call runs: written inline, or a constant or function of the same file. */
function handlerOf(argument: ts.Expression | undefined, sourceFile: ts.SourceFile): ts.Node | undefined {
  if (!argument || !ts.isIdentifier(argument)) return argument;
  let found: ts.Node | undefined;
  const find = (node: ts.Node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === argument.text) found = node;
    if (ts.isVariableDeclaration(node) && node.name.getText() === argument.text) found = node.initializer;
    if (!found) ts.forEachChild(node, find);
  };
  find(sourceFile);
  return found;
}

/** History entries that a Back or Forward handler adds. The browser already moved, so each one cuts off Forward. */
function entriesAdded(handler: ts.Node): ts.Node[] {
  const added: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(?:navigate|commitHistory)$/.test(node.expression.text)) {
      const options = node.arguments[1];
      const replace =
        options && ts.isObjectLiteralExpression(options)
          ? options.properties.find((property) => property.name?.getText() === "replace")
          : undefined;
      // Options from elsewhere and a computed `replace` stay with the reviewer.
      const pushes = replace
        ? ts.isPropertyAssignment(replace) && replace.initializer.kind === ts.SyntaxKind.FalseKeyword
        : !options || ts.isObjectLiteralExpression(options);
      if (pushes) added.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(handler);
  return added;
}

/** Built-in web pages share the shell's history owner. Auth and standalone PWAs own their documents. */
export const rule: Rule = {
  name: "app-navigation",
  description: "Built-in Cloud pages use pageSwap and @k2b/ssr/nav for URL changes, Back and Forward, and unsaved input",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    // The platform's forms render inside those pages: they keep their input by the same rules.
    for (const id of [...httpAppIds(workspaceRoot), "cloud"]) {
      if (id === "pwa") continue;
      const platform = id === "cloud";
      const src = join(workspaceRoot, packageDir(id), "src");
      const config = join(src, "config.ts");
      for (const file of listFiles(src, sourceFilePattern)) {
        if (
          isTestFile(file) ||
          /(?:^|\/)(?:auth|pwa|fixtures|test)\//.test(relative(src, file)) ||
          /\.(?:test-|browser-|fixture\.)/.test(relative(src, file))
        )
          continue;
        const source = readFileSync(file, "utf8");
        const guarded = source.includes("beforeunload");
        if (
          platform
            ? !guarded
            : file !== config && !/pushState|replaceState|popstate|location|preventDefault|listenPopState/.test(source) && !guarded
        )
          continue;
        const parsed = parseSource(file, source);
        findings.push(...parsed.findings);
        const { sourceFile } = parsed;
        const report = (node: ts.Node, message: string) =>
          findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1, message });
        const listens = (node: ts.CallExpression, event: string) => {
          const [first] = node.arguments;
          return (
            /^(?:(?:window|globalThis)\.)?addEventListener$/.test(node.expression.getText()) &&
            first !== undefined &&
            ts.isStringLiteralLike(first) &&
            first.text === event
          );
        };
        const visitUnload = (node: ts.Node) => {
          if (ts.isCallExpression(node) && listens(node, "beforeunload"))
            report(node, "A page swap never fires beforeunload. Use protectUnsavedInput from @k2b/ssr/nav for every way out.");
          ts.forEachChild(node, visitUnload);
        };
        if (guarded && !source.includes("onBeforeLeave") && !guardedElsewhere.has(relative(workspaceRoot, file))) visitUnload(sourceFile);
        if (platform) continue;
        const visit = (node: ts.Node) => {
          if (ts.isJsxAttribute(node) && interceptsAnchor(node))
            report(node, "Use a Link with onNavigate so SSR handles modified clicks, pending state and cancellation.");
          if (ts.isCallExpression(node)) {
            const method = node.expression.getText();
            const [first] = node.arguments;
            if (method === "listenPopState") {
              const handler = handlerOf(first, sourceFile);
              for (const entry of handler ? entriesAdded(handler) : [])
                report(
                  entry,
                  "Back or Forward already changed the address, so a new entry cuts off Forward. Ask first with protectUnsavedInput({ leaves }), or replace the entry after a failed load.",
                );
            }
            if (file === config && method === "defineApp" && first && ts.isObjectLiteralExpression(first)) pageScopes(first, report);
            // Metadata like a column's saved scroll offset does not change the URL.
            if (/^(?:(?:window|globalThis)\.)?history\.(?:pushState|replaceState)$/.test(method) && node.arguments.length >= 3)
              report(node, "Use @k2b/ssr/nav to change the URL after the view is ready.");
            if (listens(node, "popstate"))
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
