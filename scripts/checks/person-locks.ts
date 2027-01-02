import { readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listPackageFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const MANY = "lockPeople";
const ONE = "lockPersonBeforeEnd";
const REMOVE = "deletePerson";

/** A statement that locks rows of `auth.users`, with the strength of the lock and the table it names. */
const LOCK =
  /\bauth\.users\b(?:\s+(?:AS\s+)?(?!WHERE\b|JOIN\b|LEFT\b|ORDER\b|FOR\b)(\w+))?[^;]*?\bFOR\s+(NO KEY UPDATE|UPDATE|SHARE|KEY SHARE)\b(?:\s+OF\s+(\w+))?/gi;
/** `id = ${…}` or `uid = person`, but not `id = ANY(…)` and not `u.id = other.id`. */
const ONE_ACCOUNT = /\bu?id\s*=\s*(?:\$\{|(?!ANY\b)\w+(?![\w.(]))/i;

const STRONG_IN_SYNC = `A transaction that changes many accounts locks each of them \`FOR NO KEY UPDATE\`. Somebody who writes in a chat waits for \`FOR UPDATE\`, and the transaction can wait for them. \`${MANY}()\` takes the strong locks that it needs`;
const STRONG_ON_MANY = `This locks several accounts \`FOR UPDATE\`, and somebody who writes in a chat waits for that. Use \`FOR NO KEY UPDATE\`, which still keeps every other change of these accounts out`;
const PERSON_FIRST = `This removes a person whose account it locks before. Somebody who writes has the chat and then needs the person, so a removal takes the chats first: begin the transaction with \`${ONE}()\`, or with \`${MANY}()\` of a \`transactionOverPeople()\` for several people`;

const MANY_FIRST = `This removes several people in one transaction, and the first can write in a chat of the next. Use \`transactionOverPeople()\` and begin it with \`${MANY}()\`, which takes the chats of all of them`;

const NAMED_USERNAME =
  "This update names the username in every case. Postgres then locks the whole account, even when the username stays as it is, and somebody who writes in a chat waits for that. Add `uid` to the statement only when it changes";

/** `UPDATE auth.users SET … uid = …`, up to the condition. */
const USERNAME_IN_UPDATE = /\bUPDATE\s+auth\.users\b[^;]*?\bSET\b(?:(?:(?!\bWHERE\b|\bFROM\b)[^;])*?,)?\s*uid\s*=/i;

const isText = (node: ts.Node) => ts.isTemplateLiteral(node) || ts.isStringLiteral(node);

/** The text of a statement, without the texts inside its expressions: each of them is looked at on its own. */
const textOf = (node: ts.Node): string => {
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `\${} ${span.literal.text}`).join("");
  return ts.isStringLiteralLike(node) ? node.text : "";
};

const isCallOf = (node: ts.Node, ...names: string[]): boolean =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && names.includes(node.expression.text);

/** Whether a node runs again and again in the function around it. A loop around the whole transaction does not count. */
const isRepeated = (node: ts.Node): boolean => {
  for (let at = node.parent; at && !ts.isFunctionLike(at); at = at.parent) if (ts.isIterationStatement(at, false)) return true;
  return false;
};

const contains = (node: ts.Node, test: (node: ts.Node) => boolean): boolean =>
  test(node) || !!ts.forEachChild(node, (child) => contains(child, test) || undefined);

/** Whether a statement leaves the brackets that it began in: then the lock is on the table around them. */
const leavesItsBrackets = (statement: string): boolean => {
  let depth = 0;
  for (const sign of statement)
    if (sign === "(") depth++;
    else if (sign === ")" && --depth < 0) return true;
  return false;
};

const locksOnPeople = (text: string) =>
  [...text.matchAll(LOCK)]
    .filter(([statement, alias, , of]) => (!of || of === alias || of === "users") && !leavesItsBrackets(statement))
    .map(([statement, , strength]) => ({ strong: strength!.toUpperCase() === "UPDATE", statement }));

const isLock = (node: ts.Node): boolean => isText(node) && locksOnPeople(textOf(node)).length > 0;

export const personLockFindings = (file: string, source: string): Finding[] => {
  const { sourceFile, findings } = parseSource(file, source);
  const report = (node: ts.Node, message: string) =>
    findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1, message });
  const changesMany = contains(sourceFile, (node) => isCallOf(node, MANY));

  const visit = (node: ts.Node, outermost: ts.Node | undefined): void => {
    const home = outermost ?? (ts.isFunctionLike(node) ? node : undefined);
    if (isText(node)) {
      if (USERNAME_IN_UPDATE.test(textOf(node))) report(node, NAMED_USERNAME);
      for (const { strong, statement } of locksOnPeople(textOf(node))) {
        if (strong && changesMany) report(node, STRONG_IN_SYNC);
        else if (strong && !ONE_ACCOUNT.test(statement)) report(node, STRONG_ON_MANY);
      }
    }
    if (isCallOf(node, REMOVE) && home) {
      const first = (...names: string[]) => contains(home, (inner) => isCallOf(inner, ...names));
      if (isRepeated(node) && !first(MANY)) report(node, MANY_FIRST);
      else if (contains(home, isLock) && !first(ONE, MANY)) report(node, PERSON_FIRST);
    }
    ts.forEachChild(node, (child) => visit(child, home));
  };
  visit(sourceFile, undefined);
  return findings;
};

export const rule: Rule = {
  name: "person-locks",
  description: "A change of many accounts never makes somebody who writes in a chat wait, and a removal takes the chats first",
  run: async ({ workspaceRoot }) =>
    listPackageFiles(workspaceRoot, sourceFilePattern).flatMap((path) => {
      if (isTestFile(path)) return [];
      const source = readFileSync(path, "utf8");
      if (!source.includes("auth.users") && !source.includes(REMOVE)) return [];
      return personLockFindings(relative(workspaceRoot, path), source);
    }),
};
