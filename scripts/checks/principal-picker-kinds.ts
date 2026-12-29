import { readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listPackageFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/** Restrictions belong to the owning identity contract, never an accidental picker default. */
const restrictions: Record<string, string> = {
  "apps/cloud/services/core/src/pages/admin/rail/NavigationScreen.tsx":
    "Rail audiences select browser navigation for people, not resource authority.",
  "apps/cloud/services/core/src/pages/admin/code/PolicyScreen.tsx":
    "Code policy rules apply to groups, and the effective table resolves a person's personal Code; service accounts own no personal Code.",
  "apps/cloud/services/chat/src/frontend/v2/NewChatDialogV2.tsx":
    "A channel's audience is who may find it: groups and everyone signed in. An account of a service gets a grant of its own.",
  "apps/cloud/services/chat/src/frontend/MemberPicker.tsx":
    "Chat's existing participant model is user-backed; its membership migration owns this restriction.",
};

export const checkSource = (file: string, source: string): Finding[] => {
  if (isTestFile(file) || (!source.includes("PermissionEditor") && !source.includes("PrincipalPicker"))) return [];
  const { sourceFile: parsed, findings } = parseSource(file, source);
  const pickerNames = new Set(["PermissionEditor", "PrincipalPicker", "PrincipalPickerV2"]);
  for (const statement of parsed.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const binding of bindings.elements) {
      if (pickerNames.has((binding.propertyName ?? binding.name).text)) pickerNames.add(binding.name.text);
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText(parsed);
      if (pickerNames.has(tag)) {
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute) || attribute.name.getText(parsed) !== "allowServiceAccounts") continue;
          const value = attribute.initializer;
          // The forwarding editors delegate the same default to PrincipalPicker.
          if (
            file === "packages/cloud/src/access/PermissionEditor.tsx" ||
            file === "packages/cloud/src/access/PermissionEditorV2.tsx" ||
            file === "packages/cloud/src/access/AccessDialog.tsx"
          )
            continue;
          if (!value || (ts.isJsxExpression(value) && value.expression?.kind === ts.SyntaxKind.TrueKeyword)) continue;
          if (restrictions[file]) continue;
          findings.push({
            file,
            line: parsed.getLineAndCharacterOfPosition(attribute.getStart(parsed)).line + 1,
            message:
              "Principal pickers include service accounts by default. Document a necessary identity restriction in principal-picker-kinds.ts before excluding them.",
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return findings;
};

export const rule: Rule = {
  name: "principal-picker-kinds",
  description: "Shared grant and assignment pickers include machine principals unless their identity contract documents a restriction",
  run: async ({ workspaceRoot }) =>
    listPackageFiles(workspaceRoot, /\.tsx$/).flatMap((file) => checkSource(relative(workspaceRoot, file), readFileSync(file, "utf8"))),
};
