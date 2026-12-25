import { readFileSync } from "node:fs";
import ts from "@typescript/typescript6";
import { isTestFile, listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const LOG_LEVELS = new Set(["debug", "info", "warn", "error"]);
const TRACE_WRITES = new Set(["record", "end", "complete"]);
/** A log function that a caller handed over, such as `warn(…)` or `logError(…)`. */
const LOG_FUNCTION = /^(?:warn|log[A-Z]\w*)$/;
const LOGGER = /(?:^|\.)(?:\w*[lL]og|\w*[lL]ogger)(?:\([^]*\))?$/;
const ERROR_NAME = /^(?:e|err|error|cause|reason|failure|caught|thrown|\w+Error)$/;
/** Where a promise or an error keeps another error, as in `result.reason` and `error.cause`. `result.error` is a refusal. */
const ERROR_PROPERTY = /^(?:cause|reason)$/;
/** A local helper that turns an error into its message. `errorText` from the platform is the safe one. */
const MESSAGE_HELPER = /^\w*[mM]essage$/;

const isErrorName = (node: ts.Expression | undefined): node is ts.Expression => {
  if (!node) return false;
  const bare = ts.isParenthesizedExpression(node) ? node.expression : node;
  if (ts.isAsExpression(bare) || ts.isNonNullExpression(bare)) return isErrorName(bare.expression);
  return ts.isPropertyAccessExpression(bare) ? ERROR_PROPERTY.test(bare.name.text) : ts.isIdentifier(bare) && ERROR_NAME.test(bare.text);
};

/** The error whose message `node` reads, or undefined. */
export const flattenedError = (node: ts.Node): ts.Expression | undefined => {
  if (ts.isConditionalExpression(node)) {
    const { condition, whenTrue } = node;
    return ts.isBinaryExpression(condition) &&
      condition.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
      condition.right.getText() === "Error" &&
      whenTrue.getText() === `${condition.left.getText()}.message`
      ? condition.left
      : undefined;
  }
  if (ts.isPropertyAccessExpression(node))
    return (node.name.text === "message" || node.name.text === "stack") && isErrorName(node.expression) ? node.expression : undefined;
  if (ts.isTemplateSpan(node)) return isErrorName(node.expression) ? node.expression : undefined;
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return undefined;
  const [argument] = node.arguments;
  return (node.expression.text === "String" || MESSAGE_HELPER.test(node.expression.text)) && isErrorName(argument) ? argument : undefined;
};

const writes = (node: ts.CallExpression): boolean => {
  if (ts.isIdentifier(node.expression)) return LOG_FUNCTION.test(node.expression.text);
  if (!ts.isPropertyAccessExpression(node.expression)) return false;
  const receiver = node.expression.expression.getText();
  const method = node.expression.name.text;
  return receiver === "trace" ? TRACE_WRITES.has(method) : LOG_LEVELS.has(method) && LOGGER.test(receiver);
};

/** The reason that a job stores in its dead letter, as in `{ action: "dead_letter", reason: … }`. */
const deadLetterReason = (node: ts.Node): ts.Expression | undefined => {
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  const value = (name: string) => node.properties.filter(ts.isPropertyAssignment).find((property) => property.name.getText() === name);
  return value("action")?.initializer.getText() === '"dead_letter"' ? value("reason")?.initializer : undefined;
};

/**
 * Every place in a log, a trace or a dead letter that turns an error into text before the platform can read its fields.
 *
 * This reads one call. It does not see a text that was made earlier or in another file, such as a `detail` that a helper
 * filled with `error.message`. A helper therefore returns the error itself, or keeps it as the `cause` of its own error.
 */
export const findFlattenedErrors = (source: ts.SourceFile): { node: ts.Node; error: ts.Expression }[] => {
  const found: { node: ts.Node; error: ts.Expression }[] = [];
  const inside = (node: ts.Node): void => {
    const error = flattenedError(node);
    if (error) found.push({ node, error });
    else ts.forEachChild(node, inside);
  };
  const visit = (node: ts.Node): void => {
    const reason = deadLetterReason(node);
    if (reason) inside(reason);
    else if (ts.isCallExpression(node) && writes(node)) for (const argument of node.arguments) inside(argument);
    else ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

export const checkSource = (file: string, source: string): Finding[] => {
  if (!/[lL]og|trace|warn|dead_letter/.test(source)) return [];
  const { sourceFile, findings } = parseSource(file, source);
  const flattened = findFlattenedErrors(sourceFile).map(({ node, error }) => ({
    file,
    line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
    message: `pass the error itself to the log, as in { error${error.getText() === "error" ? "" : `: ${error.getText()}`} }, or errorText(${error.getText()}) from @k2b/cloud/services where text is needed: the message of a database error can quote the row`,
  }));
  return [...findings, ...flattened];
};

export const rule: Rule = {
  name: "log-errors",
  description: "logs, traces and dead letters receive the error itself, so database errors show their code and never a value",
  run: async ({ workspaceRoot }) =>
    ["packages/cloud/src", "apps/cloud/services"]
      .flatMap((folder) => listFiles(`${workspaceRoot}/${folder}`, sourceFilePattern))
      .filter((file) => !isTestFile(file))
      .sort()
      .flatMap((file) => checkSource(file, readFileSync(file, "utf8"))),
};
