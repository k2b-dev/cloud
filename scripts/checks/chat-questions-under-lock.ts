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

/** An `UPDATE` or `DELETE`, which waits for the row that it changes. */
const CHANGE = /\bUPDATE\s+(?:ONLY\s+)?[a-z_]+\.[a-z_]+|\bDELETE\s+FROM\b/i;
/** The functions that ask the rule for one chat. */
const ASKING_CALLS = new Set(["chatAccess", "getConversation", "getConversationByShortId", "getConversationToUse"]);
/** The functions that ask it again after they have locked the chat, or in the transaction that did. */
const ASKING_AGAIN_CALLS = new Set(["askUnderLock", "lockChatToUse", "changeChatToUse", "draftPerson", "lockDraftPerson"]);

const REPAIR =
  "The answer is then from before the wait, and somebody who lost the chat meanwhile goes on. Ask again in a statement of its own after the lock, with `lockChatToUse()` or `changeChatToUse()` of packages/cloud/src/ai/chat-asker.ts";
const MESSAGES = {
  lock: `asks who may use a chat in the statement that waits for a lock. ${REPAIR}`,
  change: `asks who may use a chat in the statement that changes something and waits for it. ${REPAIR}`,
  before: `locks a chat after the question who may use it, and never asks again. ${REPAIR}`,
};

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

const nameOfCall = ({ expression }: ts.CallExpression): string =>
  ts.isPropertyAccessExpression(expression) ? expression.name.text : ts.isIdentifier(expression) ? expression.text : "";

/** The function around a node, or the file. */
const functionAround = (node: ts.Node): ts.Node => {
  let around = node.parent;
  while (around.parent && !ts.isFunctionLike(around)) around = around.parent;
  return around;
};
const contains = (outer: ts.Node, inner: ts.Node): boolean => outer.pos <= inner.pos && inner.end <= outer.end;

export const chatQuestionFindings = (file: string, source: string): Finding[] => {
  const { sourceFile, findings } = parseSource(file, source);
  const names = questionNames(sourceFile);
  const report = (node: ts.Node, message: string) =>
    findings.push({ file, line: sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1, message });
  const questions: ts.Node[] = [];
  const locks: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && [ASKING_CALLS, ASKING_AGAIN_CALLS].some((calls) => calls.has(nameOfCall(node)))) questions.push(node);
    if (ts.isTaggedTemplateExpression(node)) {
      const text = textOf(node.template);
      const waits = WAITING_LOCK.test(text);
      if (writesQuestion(node, names)) {
        if (isStatement(node)) questions.push(node);
        if (waits) report(node, MESSAGES.lock);
        else if (isStatement(node) && CHANGE.test(text)) report(node, MESSAGES.change);
      } else if (waits && /\bai\.conversations\b/.test(text)) locks.push(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  for (const lock of locks) {
    // Only what runs in the same function or in one around it stands before or after the lock.
    const near = questions.filter((question) => contains(functionAround(question), lock) || contains(functionAround(lock), question));
    if (near.some((question) => question.pos < lock.pos) && !near.some((question) => question.pos > lock.pos))
      report(lock, MESSAGES.before);
  }
  return findings;
};

/**
 * A statement takes its view of the data when it begins. If it waits for a lock, it goes on with the new row that it locks and
 * with the old view of everything else, such as the account of a person and the grants of an agent.
 *
 * The rule reports three forms:
 *
 * - a statement that asks and always ends with a lock. The same query with the lock only for its first run, as
 *   `${lock ? tx\`FOR UPDATE\` : tx\`\`}`, is the right form;
 * - an `UPDATE` or `DELETE` that asks, because it waits for the row as well;
 * - a chat that is locked after the question, in the same function or in one inside it, and no question after the lock.
 *
 * It looks at one function at a time. So it does not see a function that asks and calls another one that locks, a lock in a
 * variable or under a condition, `find(true)` without the second question, a question from another file under another name,
 * and text in `sql.unsafe()`.
 */
export const rule: Rule = {
  name: "chat-questions-under-lock",
  description: "Who may use a chat is asked again after the lock, never only before it or in the statement that waits for it",
  run: async ({ workspaceRoot }) =>
    listPackageFiles(workspaceRoot, sourceFilePattern).flatMap((path) => {
      if (isTestFile(path)) return [];
      const source = readFileSync(path, "utf8");
      if (![...RULE_FUNCTIONS, ...ASKING_CALLS].some((name) => source.includes(name))) return [];
      return chatQuestionFindings(relative(workspaceRoot, path), source);
    }),
};
