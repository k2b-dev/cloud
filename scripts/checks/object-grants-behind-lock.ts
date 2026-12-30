import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** An application declares its grants. Only Cloud itself reads a declaration. */
const FOLDERS = ["packages/cloud/src", "apps/cloud/services/core/src"];

const READER = "packages/cloud/src/services/object-service-account-grants.ts";
/** Both see the functions and call none of them. */
const ALLOWED: Record<string, string> = {
  [READER]: "hands them out only for an object that it has locked for somebody who manages it",
  "packages/cloud/src/_internal/capabilities.ts": "checks at the start that the declaration is complete",
};

/** The file has to do with the declaration of a type: it names its type, or reads `serviceAccounts` from a definition. */
const DECLARATION =
  /\bObjectServiceAccount(?:sDeclaration|Grants)\b|\.types\b|\bCapabilityDefinitions\b|\bCapabilityResourceTypeDefinition\b/;

/** The lines that take `grants` out of an object: `x.grants`, `x["grants"]` and `const { grants } = x`. */
export const grantReads = (fileName: string, source: string) => {
  const { sourceFile, findings } = parseSource(fileName, source);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    const read =
      (ts.isPropertyAccessExpression(node) && node.name.text === "grants") ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "grants") ||
      (ts.isBindingElement(node) &&
        ts.isObjectBindingPattern(node.parent) &&
        !node.dotDotDotToken &&
        (node.propertyName ?? node.name).getText(sourceFile).replaceAll(/["']/g, "") === "grants");
    if (read) lines.push(sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { lines, findings };
};

/**
 * `grants.write` and `grants.remove` of a type with service accounts check nothing themselves. Whoever reads them from
 * the declaration could change who has access without a lock and without asking who may do it.
 */
export const rule: Rule = {
  name: "object-grants-behind-lock",
  description: "only one file reads the grants that a type declares for service accounts, behind the lock and the check",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    let reader = false;
    for (const file of FOLDERS.flatMap((folder) => listFiles(join(workspaceRoot, folder), sourceFilePattern)).sort()) {
      if (isTestFile(file)) continue;
      const source = readFileSync(file, "utf8");
      if (!source.includes("grants") || !DECLARATION.test(source)) continue;
      const path = relative(workspaceRoot, file);
      const { lines, findings: unparsed } = grantReads(file, source);
      findings.push(...unparsed);
      reader ||= path === READER && lines.length > 0;
      if (ALLOWED[path]) continue;
      for (const line of lines)
        findings.push({
          file,
          line,
          message: `Reads the grants of a declaration, which check nothing themselves. Take \`managed\` from \`lock()\` in ${READER} instead`,
        });
    }
    if (!reader)
      findings.push({ file: join(workspaceRoot, READER), message: "No longer reads the grants. Name their new reader in this rule." });
    return findings;
  },
};
