import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { packageDir, packageIds } from "../workspace";
import { isTestFile, listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

const message =
  "Use Lightbox from @k2b/ui/v2 for file previews. Use embedded inside a page or a workflow dialog. Keep editors that save changes (/en/ui/v2/content).";

/** The standalone libraries own the viewers themselves; the rule is about applications showing files. */
const LIBRARIES = new Set(["ui", "ssr", "editor"]);

// A page may also open a confirmation, or host an editor. Inspect the element itself.
// An inline video or audio control may belong to a recorder. Keep the dialog guard for those.
const opensDialog = /dialogCore\.open\s*\(|prompts\.dialog\s*[<(]|<PanelDialog[\s>]|<Dialog[\s>.]|<Modal[\s>]|\.showModal\s*\(/;
const preview = /\bLightbox\b|<(?:PdfViewer|FileView|VideoPlayer|video|audio)[\s>/]/;

export const rule: Rule = {
  name: "file-previews",
  description: "Applications share Lightbox for embedded and full-screen file previews",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const packages = packageIds(workspaceRoot);
    for (const name of packages) {
      if (LIBRARIES.has(name)) continue;
      for (const file of listFiles(join(workspaceRoot, packageDir(name), "src"), /\.tsx?$/)) {
        if (isTestFile(file) || /\.browser-harness\.tsx$/.test(file)) continue;
        const source = readFileSync(file, "utf8");
        if (!preview.test(source)) continue;
        const dialog = opensDialog.test(source);
        const { sourceFile: tree, findings: errors } = parseSource(file, source);
        findings.push(...errors);
        // Include lazy entry points as well as direct component imports.
        for (const statement of tree.statements) {
          if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))) continue;
          const source = statement.moduleSpecifier;
          if (!source || !ts.isStringLiteral(source) || source.text !== "@k2b/ui") continue;
          const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
          if (!bindings || !(ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) continue;
          for (const part of bindings.elements) {
            if ((part.propertyName ?? part.name).text !== "Lightbox" || part.isTypeOnly) continue;
            findings.push({ file, line: tree.getLineAndCharacterOfPosition(part.getStart(tree)).line + 1, message });
          }
        }
        const visit = (node: ts.Node) => {
          if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
            const tag = node.tagName.getText(tree);
            const editor =
              tag === "FileView" &&
              node.attributes.properties.some((prop) => ts.isJsxAttribute(prop) && prop.name.getText(tree) === "save");
            if (!editor && (["PdfViewer", "FileView", "VideoPlayer"].includes(tag) || (dialog && (tag === "video" || tag === "audio")))) {
              findings.push({
                file,
                line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
                message: `<${tag}>: ${message}`,
              });
            }
          }
          ts.forEachChild(node, visit);
        };
        visit(tree);
      }
    }
    return findings;
  },
};
