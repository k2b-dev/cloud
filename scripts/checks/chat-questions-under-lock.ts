import { readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "@typescript/typescript6";
import { isTestFile, listPackageFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/** The functions of the platform that write the rule for chats into a statement (#7320). */
const RULE_FUNCTIONS = ["chatAccessSql", "storedPersonChatAccessSql", "chatsOfAskerSql"];
/** A lock that waits for somebody else. */
const WAITING_LOCK =
  /\bFOR\s+(?:NO\s+KEY\s+UPDATE|UPDATE|KEY\s+SHARE|SHARE)\b(?!(?:\s+OF\s+[\w.]+(?:\s*,\s*[\w.]+)*)?\s+(?:NOWAIT|SKIP\s+LOCKED))/i;

const MESSAGE =
  "asks who may use a chat in the statement that waits for a lock. The answer is then from before the wait, and somebody who lost the chat meanwhile goes on. Ask again in a statement of its own after the lock: `askUnderLock()` in packages/cloud/src/ai/chat-asker.ts shows the form";

/** The text that a statement always has. What stands inside its expressions is looked at on its own. */
const textOf = (node: ts.TemplateLiteral): string =>
  ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map((span) => `\${}${span.literal.text}`).join("") : node.text;

/** A whole query, not a fragment for one. */
const isStatement = (node: ts.TaggedTemplateExpression): boolean =>
  /^\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(textOf(node.template));

/** Whether an expression writes the question: a call of one of these names, also inside a fragment. */
const writesQuestion = (node: ts.Node, names: ReadonlySet<string>): boolean => {
  if (ts.isCallExpression(node)) return ts.isIdentifier(node.expression) && names.has(node.expression.text);
  if (ts.isIdentifier(node)) return names.has(node.text);
  if (ts.isPropertyAccessExpression(node) || ts.isParenthesizedExpression(node)) return writesQuestion(node.expression, names);
  if (ts.isConditionalExpression(node)) return writesQuestion(node.whenTrue, names) || writesQuestion(node.whenFalse, names);
  if (!ts.isTaggedTemplateExpression(node) || !ts.isTemplateExpression(node.template)) return false;
  return node.template.templateSpans.some((span) => writesQuestion(span.expression, names));
};

/** The functions, and the names that a file gives to what they write. */
const questionNames = (sourceFile: ts.SourceFile): Set<string> => {
  const names = new Set(RULE_FUNCTIONS);
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const made = ts.isArrowFunction(node.initializer) ? node.initializer.body : node.initializer;
      if (!(ts.isTaggedTemplateExpression(made) && isStatement(made)) && writesQuestion(made, names)) names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  // A name can stand for another one that is written further down.
  for (let known = 0; known !== names.size; ) {
    known = names.size;
    visit(sourceFile);
  }
  return names;
};

export const chatQuestionFindings = (file: string, source: string): Finding[] => {
  const { sourceFile, findings } = parseSource(file, source);
  const names = questionNames(sourceFile);
  const visit = (node: ts.Node): void => {
    if (ts.isTaggedTemplateExpression(node) && WAITING_LOCK.test(textOf(node.template)) && writesQuestion(node, names))
      findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1, message: MESSAGE });
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

/**
 * A statement takes its view of the data when it begins. If it waits for a lock, it goes on with the new row that it locks and
 * with the old view of everything else, such as the account of a person and the grants of an agent.
 *
 * The rule reports a statement that always ends with a lock. The same query with the lock only for its first run, as
 * `${lock ? tx\`FOR UPDATE\` : tx\`\`}`, is the right form. It does not see a lock under another condition, a statement that
 * gets the question from another file under another name, and an `UPDATE` or `DELETE`, which writes at once and hands nothing
 * to a later statement.
 */
export const rule: Rule = {
  name: "chat-questions-under-lock",
  description: "Who may use a chat is asked again after the lock, never only in the statement that waits for it",
  run: async ({ workspaceRoot }) =>
    listPackageFiles(workspaceRoot, sourceFilePattern).flatMap((path) => {
      if (isTestFile(path)) return [];
      const source = readFileSync(path, "utf8");
      if (!RULE_FUNCTIONS.some((name) => source.includes(name)) || !/\bFOR\s/i.test(source)) return [];
      return chatQuestionFindings(relative(workspaceRoot, path), source);
    }),
};
