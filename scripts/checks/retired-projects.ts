import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { listFiles, parseSource } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * The files that may still name what is left of the Projects of the Assistant, each with its reason. The tables stay
 * until their content is converted (#7308), so nothing that runs may read or write them meanwhile.
 */
const ALLOWED: Readonly<Record<string, string>> = {
  "packages/cloud/src/ai/migrate.ts":
    "creates the tables and the link of a chat, and drops what an older Core installs; the database test reads its functions",
  "apps/cloud/services/assistant/src/migrate.ts": "the old step that removes Studio also removes the references of a Project to it",
};

const scannedFile = /\.(?:tsx?|[cm]?js|sql|sh|py|md)$/;
/** Tests and fixtures prepare old data. */
const testFile = /\.(?:test|spec|acceptance)\.[^/]+$|\.[a-z-]*fixtures?\.[^/]+$|\/(?:test|tests|fixtures|__tests__)\//;

/** `ai.projects`, also quoted, over two lines, or with a part of the name filled in. */
const projectTable = /(?<![\w.])"?ai"?\s*\.\s*"?project(?:s\b|_)|(?<!\w)project_(?:access|files|knowledge|skills|resource_refs)(?!\w)/i;
const projectColumn = /(?<!\w)project_id(?!\w)/i;
/** The schema of a table. After `distinct from` and in `extract(… from` stands a column, and after `on` a table only before `(`. */
const namedTable =
  /(?:(?<!\bdistinct\s+|\bextract\s*\([^)]*)\bfrom|\b(?:join|into|update|table))\s+(?:only\s+)?"?(\w+)"?\s*\.\s*"?\w+|\bon\s+"?(\w+)"?\s*\.\s*"?\w+"?\s*\(/gi;
const removedDomain = /'project-(?:list|detail|context)'/;

/** The link of a chat is a column of `ai`. In a text that names only tables of other schemas it is their own column. */
const namesChatLink = (text: string): boolean => {
  if (!projectColumn.test(text)) return false;
  const schemas = [...text.matchAll(namedTable)].map((match) => (match[1] ?? match[2])?.toLowerCase());
  return schemas.length === 0 || schemas.includes("ai");
};

/** What of the Projects a text names, as SQL. */
const namedIn = (text: string): string | null => {
  if (projectTable.test(text)) return "a table of the Projects";
  if (namesChatLink(text)) return "the Project of a chat";
  return removedDomain.test(text) ? "a live update about Projects" : null;
};

const removedName =
  /^(?:aiProjects|aiProjectsRoutes|AiProjects?(?:[A-Z]\w*)?|AI_PROJECT_\w+|projectSkills|linkProject|linkedProjects|setConversationProject|expectedProjectId|projectToolEnabled|projectChat)$/;
const removedModule =
  /(?:^|\/)(?:ai\/|\.\/)(?:projects|projects-routes|project-tool)(?:\.[cm]?[jt]sx?)?$|(?:^|\/)admin-ai-projects(?:\.[cm]?[jt]sx?)?$/;

/** Every name above holds one of these, so a file without them needs no parser. */
const mayName =
  /project(?:s\b|_|-(?:list|detail|context)\b|-tool|Skills|ToolEnabled|Chat)|AiProject|linkProject|ConversationProject|expectedProjectId/i;

const messageFor = (what: string) =>
  `Names ${what}. The Projects of the Assistant are gone: nothing that runs reads or writes them. If this file has to, add it with its reason to ALLOWED in scripts/checks/retired-projects.ts.`;

/** The text of a string, a template or a concatenation; an expression inside it stands as `?`. Null for other nodes. */
const textOf = (node: ts.Node): string | null => {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return textOf(node.expression);
  if (ts.isTemplateExpression(node))
    return node.head.text + node.templateSpans.map((span) => (textOf(span.expression) ?? "?") + span.literal.text).join("");
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [left, right] = [textOf(node.left), textOf(node.right)];
    return left === null && right === null ? null : `${left ?? "?"}${right ?? "?"}`;
  }
  return null;
};

export const retiredProjectNames = (file: string, source: string): Finding[] => {
  if (!mayName.test(source)) return [];
  if (!/\.(?:tsx?|[cm]?js)$/.test(file)) {
    return source.split("\n").flatMap((line, index) => {
      // A name can end on the next line; it is reported where it starts.
      const next = source.split("\n", index + 2)[index + 1] ?? "";
      const what = namedIn(line) ?? (/\.\s*$|\bai"?\s*$/i.test(line) || /^\s*\./.test(next) ? namedIn(`${line}\n${next}`) : null);
      return what ? [{ file, line: index + 1, message: messageFor(what) }] : [];
    });
  }
  const { sourceFile, findings } = parseSource(file, source);
  const report = (node: ts.Node, what: string) => {
    findings.push({
      file,
      line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
      message: messageFor(what),
    });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && removedName.test(node.text)) report(node, `${node.text}, which was removed with the Projects`);
    const text = textOf(node);
    if (text !== null) {
      const what = namedIn(text) ?? (removedModule.test(text) ? "a module that was removed with the Projects" : null);
      // One finding for the whole text; the parts of a text without one can still hold a query of their own.
      if (what) return report(node, what);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

/** The findings of a repository; `allowed` names the files that may hold these names. */
export const checkRetiredProjects = (workspaceRoot: string, allowed: Readonly<Record<string, string>>): Finding[] => {
  const findings = ["packages", "apps", "scripts", "skills"].flatMap((folder) =>
    listFiles(join(workspaceRoot, folder), scannedFile).flatMap((file) => {
      const path = relative(workspaceRoot, file).replaceAll("\\", "/");
      if (testFile.test(path) || allowed[path] !== undefined) return [];
      // Markdown counts where a program or a model follows it. The documentation tells people what was removed.
      if (path.endsWith(".md") && !/(?:^|\/)skills\//.test(path)) return [];
      return retiredProjectNames(file, readFileSync(file, "utf8"));
    }),
  );
  for (const path of Object.keys(allowed)) {
    const file = join(workspaceRoot, path);
    if (!existsSync(file) || retiredProjectNames(file, readFileSync(file, "utf8")).length === 0)
      findings.push({
        file,
        message: "Names nothing of the Projects any more. Remove it from ALLOWED in scripts/checks/retired-projects.ts.",
      });
  }
  return findings;
};

export const rule: Rule = {
  name: "retired-projects",
  description: "Nothing that runs reads or writes the former Projects of the Assistant, or uses their removed names",
  run: async ({ workspaceRoot }) => checkRetiredProjects(workspaceRoot, ALLOWED),
};
