import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

// Generic Mail services may use the explicit command-legacy-effects bridge while
// old rules and their provider effects drain. Private rule adapters stay behind it.
// The shared workflow engine and its Grids consumers remain supported.
const retainedMailFiles = new Set([
  "apps/cloud/services/mail/src/index.ts",
  "apps/cloud/services/mail/src/migrate.ts",
  "apps/cloud/services/mail/src/service/commands.ts",
  "apps/cloud/services/mail/src/service/command-runtime.ts",
  "apps/cloud/services/mail/src/service/conversation-summary-ai.ts",
  "apps/cloud/services/mail/src/service/command-message-state.ts",
  "apps/cloud/services/mail/src/service/template-rendering.ts",
  "apps/cloud/services/mail/src/service/application-ai-runtime.ts",
  "apps/cloud/services/mail/src/service/conversation-summary.ts",
  "apps/cloud/services/mail/src/service/conversation-summary-jobs.ts",
  "apps/cloud/services/mail/src/service/conversation-summary-lifecycle.ts",
  "apps/cloud/services/mail/src/service/conversation-summary-migrate.ts",
  "apps/cloud/services/mail/src/service/conversation-participants.ts",
  "apps/cloud/services/mail/src/service/conversation-keeps.ts",
  "apps/cloud/services/mail/src/service/kept-conversations.ts",
]);

export const checkSource = (file: string, source: string, workspaceRoot: string): Finding[] => {
  const path = relative(workspaceRoot, file).replaceAll("\\", "/");
  if (isTestFile(path) || path.includes(".test-fixture.")) return [];
  const cloudSource = path.startsWith("packages/cloud/src/");
  // Model replacement deliberately rewrites retained workflow versions.
  if (path === "packages/cloud/src/ai/model-delete.ts" || path.startsWith("packages/cloud/src/workflows/")) return [];
  if (!cloudSource && !retainedMailFiles.has(path)) return [];

  const engine = resolve(workspaceRoot, "packages/cloud/src/workflows");
  const workflowImport = (specifier: string): boolean => {
    const mailRoot = resolve(workspaceRoot, "apps/cloud/services/mail/src");
    const localMailTarget = specifier.startsWith("@/")
      ? resolve(mailRoot, specifier.slice(2))
      : specifier.startsWith(".")
        ? resolve(dirname(file), specifier)
        : isAbsolute(specifier)
          ? specifier
          : resolve(workspaceRoot, specifier);
    if (retainedMailFiles.has(path)) {
      // Startup preserves the rule fencing schema and upgrades stored target policies before old effects drain.
      if (
        path === "apps/cloud/services/mail/src/migrate.ts" &&
        ["service/workflow-effect-order-schema", "service/incoming-automation-targets-migrate"].some(
          (migration) => localMailTarget === resolve(mailRoot, migration),
        )
      )
        return false;
      const local = relative(mailRoot, localMailTarget).replaceAll("\\", "/");
      if (
        local === "workflows" ||
        local.startsWith("workflows/") ||
        /^service\/workflows(?:\.ts)?$/u.test(local) ||
        (path.startsWith("apps/cloud/services/mail/src/service/") && /^service(?:\/index(?:\.ts)?)?$/u.test(local)) ||
        /^service\/(workflow-|incoming-automation|automation-|automatic-reply|auto-reply)/u.test(local)
      )
        return true;
      if (
        /^service\/command-legacy-effects(?:\.ts)?$/u.test(local) &&
        !["apps/cloud/services/mail/src/service/commands.ts", "apps/cloud/services/mail/src/service/command-runtime.ts"].includes(path)
      )
        return true;
    }
    if (specifier === "@k2b/cloud/workflows" || specifier.startsWith("@k2b/cloud/workflows/")) return true;
    const target = specifier.startsWith(".")
      ? resolve(dirname(file), specifier)
      : isAbsolute(specifier)
        ? specifier
        : resolve(workspaceRoot, specifier);
    return target === engine || target.startsWith(`${engine}/`);
  };
  const { sourceFile: ast, findings } = parseSource(file, source);
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && workflowImport(node.text)) {
      const parent = node.parent;
      if (
        ((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) && parent.moduleSpecifier === node) ||
        ts.isExternalModuleReference(parent) ||
        (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
        (ts.isCallExpression(parent) &&
          (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(parent.expression) && parent.expression.text === "require")) &&
          parent.arguments[0] === node)
      )
        findings.push({
          file,
          line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1,
          message: "Retained services use AI tasks and Mail-owned helpers; rule adapters belong behind command-legacy-effects until drain.",
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return findings;
};

export const rule: Rule = {
  name: "workflow-boundaries",
  description: "shared platform and retained Mail services do not directly import the workflow engine",
  run: async ({ workspaceRoot }) =>
    ["packages/cloud/src", "apps/cloud/services/mail/src"].flatMap((directory) =>
      listFiles(join(workspaceRoot, directory), sourceFilePattern).flatMap((file) =>
        checkSource(file, readFileSync(file, "utf8"), workspaceRoot),
      ),
    ),
};
