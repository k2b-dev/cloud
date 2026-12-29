import { existsSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import ts from "@typescript/typescript6";
import { appIds } from "../workspace";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** The part of the platform and of Core that deals with service accounts, their keys and their access. */
const FOLDERS = ["packages/cloud/src", "apps/cloud/services/core/src"];
const FILE_NAME =
  /service-account|resource-end|access-basis|code-principal|own-account|^api-keys|^credential-scope|^app-access|^application-role|^changeover/;
/** Files of that part whose name does not say so. */
const FILES = [
  "packages/cloud/src/server/services/access.ts",
  "packages/cloud/src/code/accounts.ts",
  "apps/cloud/services/core/src/migrate/core/app-bootstrap.ts",
];
const FIXTURE = /(?:fixture|harness)(?:-data)?\.tsx?$/;

/** `core` runs this part and looks after the accounts of Code, so it is no application like the others here. */
const CORE = "core";
/** Also the standard by which somebody signs in. It counts only where SQL compares it with an application. */
const SIGN_IN_STANDARD = "oauth";

const MESSAGE =
  "A new application would need a change here. Take the application and its type from the reference of the object (`owner`) or from what the application declares as `serviceAccounts` at its type, and let the application decide in its own code (docs: identity/resource-api-keys)";

/**
 * Places from before, each with the reason why it still names an application. The rule reports an entry that finds
 * nothing any more, so this list only gets shorter. Do not add to it.
 */
export const EXCEPTIONS: Record<string, { count: number; reason: string }> = {
  "apps/cloud/services/core/src/migrate/core/app-bootstrap.ts": {
    count: 1,
    reason:
      "gives the key with which the application for OAuth signed in before this right had a column. It goes when no supported release is older than that column.",
  },
};

/** The applications that a file names: in a string, a pattern, SQL, or a constant such as `MAIL_APP_ID`. */
export const appNames = (fileName: string, source: string, apps: readonly string[]) => {
  const { sourceFile, findings } = parseSource(fileName, source);
  const others = apps.filter((app) => app !== CORE);
  const any = others.filter((app) => app !== SIGN_IN_STANDARD).join("|");
  // A whole string, a type, a table or a scope of the application, and the same inside quotes of SQL.
  const inText = new RegExp(
    `^(?:${any})$|^(?:${any})[.:]$|(?<![\\w./@-])(?:${any})[.:][a-z_*]|'(?:${any})'|\\bapp_id\\s*(?:=|<>|!=)\\s*'(?:${others.join("|")})'`,
  );
  const constant = new RegExp(`^(?:${any.replaceAll("-", "_").toUpperCase()})(?:_[A-Z]+)*_(?:APP_ID|RESOURCE_TYPE|TYPE)$`);
  const found: { line: number; text: string }[] = [];
  const report = (node: ts.Node, text: string) =>
    found.push({ line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1, text });
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    const text = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node);
    const match = text ? inText.exec(node.text) : null;
    if (match) report(node, match[0]);
    if (ts.isIdentifier(node) && constant.test(node.text)) report(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { found, findings };
};

/**
 * Every application offers service accounts for its objects in the same way, whether it comes with Cloud or from somebody
 * else. So the part that keeps the accounts knows no application by its name.
 */
export const rule: Rule = {
  name: "app-neutral-service-accounts",
  description: "the part of Core and the platform that deals with service accounts names no application",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const apps = appIds(workspaceRoot);
    const files = FOLDERS.flatMap((folder) => listFiles(join(workspaceRoot, folder), sourceFilePattern)).filter(
      (file) => FILE_NAME.test(basename(file)) || FILES.includes(relative(workspaceRoot, file)),
    );
    for (const file of FILES)
      if (!existsSync(join(workspaceRoot, file)))
        findings.push({ file: join(workspaceRoot, file), message: "This file moved. Name its new place in FILES." });
    const open = new Map(Object.entries(EXCEPTIONS).map(([file, { count }]) => [file, count]));
    for (const file of files.sort()) {
      if (isTestFile(file) || FIXTURE.test(file)) continue;
      const { found, findings: unparsed } = appNames(file, readFileSync(file, "utf8"), apps);
      findings.push(...unparsed);
      const path = relative(workspaceRoot, file);
      const allowed = open.get(path) ?? 0;
      open.delete(path);
      if (found.length === allowed) continue;
      if (found.length < allowed)
        findings.push({
          file,
          message: `Names fewer applications than its entry in EXCEPTIONS (${found.length} of ${allowed}). Lower the entry.`,
        });
      else for (const { line, text } of found) findings.push({ file, line, message: `Names an application (${text}). ${MESSAGE}` });
    }
    for (const path of open.keys())
      findings.push({
        file: join(workspaceRoot, path),
        message: "Has an entry in EXCEPTIONS but is not checked any more. Remove the entry.",
      });
    return findings;
  },
};
