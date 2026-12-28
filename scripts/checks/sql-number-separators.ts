import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";
import { listFiles, parseSource, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * PostgreSQL reads `30_000` only from version 16 on; 15 answers `trailing junk after numeric literal`. Cloud runs on 15,
 * but pull requests test on a newer server, so only the nightly run would show such a number in SQL text.
 *
 * SQL text is a tagged template (`sql`, `tx`, `db` and whatever else holds a connection, so every tag counts except the
 * few below), a string or template given to `unsafe(...)` directly, and a `.sql` file. What stands in `${…}` is
 * JavaScript. Digits in names, `$1`, quoted text and comments of SQL are no numbers; a `$$` body is read as code.
 */
const OTHER_TAGS = /(?:^String\.raw|(?:^|\.)(?:\$|css|html|path))$/;
const ROOTS = ["apps", "packages", "scripts", "tests"];

/** Comment, quoted text, `$$`, parameter, name, number, anything else: in this order, one of them always matches. */
const TOKEN =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'?|"(?:[^"]|"")*"?|\$\$|\$\d[\w$]*|[\p{L}_][\p{L}\p{N}_$]*|(\.?\d(?:[eE][+-]|[\w.])*)|[\s\S]/gu;
const DIGITS = String.raw`\d+(?:_\d+)*`;
const NUMBER = new RegExp(
  String.raw`^(?:0[xX](?:_?[\da-fA-F])+|0[oO](?:_?[0-7])+|0[bB](?:_?[01])+|(?:${DIGITS}(?:\.(?:${DIGITS})?)?|\.${DIGITS})(?:[eE][+-]?${DIGITS})?)$`,
);

/** Every number with a digit separator in one piece of SQL, with its line counted from `firstLine`. */
const inSql = (file: string, sqlText: string, firstLine: number): Finding[] => {
  const findings: Finding[] = [];
  for (const match of sqlText.matchAll(TOKEN)) {
    const number = match[1];
    if (!number?.includes("_") || !NUMBER.test(number)) continue;
    findings.push({
      file,
      line: firstLine + sqlText.slice(0, match.index).split("\n").length - 1,
      message: `"${number}" in SQL text: PostgreSQL reads digit separators only from version 16 on. Write ${number.replaceAll("_", "")}`,
    });
  }
  return findings;
};

/**
 * The SQL of a string or template literal, line by line as it stands in the source: each `${…}` becomes a name, and
 * each backslash escape becomes what keeps quoted text and word boundaries (`\'` a quote, `\n` blanks).
 */
const literalSql = (literal: ts.StringLiteral | ts.TemplateLiteral, sourceFile: ts.SourceFile): string => {
  const source = sourceFile.text;
  const text = (node: ts.Node, closing: number): string =>
    source
      .slice(node.getStart(sourceFile) + 1, node.getEnd() - closing)
      .replace(/\\([\s\S])/g, (_, next: string) => (/['"`]/.test(next) ? ` ${next}` : "  "));
  if (!ts.isTemplateExpression(literal)) return text(literal, 1);
  let sqlText = text(literal.head, 2);
  let end = literal.head.getEnd();
  for (const span of literal.templateSpans) {
    const skipped = source.slice(end, span.literal.getStart(sourceFile));
    sqlText += `x${"\n".repeat(skipped.split("\n").length - 1)}${text(span.literal, ts.isTemplateTail(span.literal) ? 1 : 2)}`;
    end = span.literal.getEnd();
  }
  return sqlText;
};

/** The findings of one TypeScript source. */
export const sourceFindings = (file: string, source: string): Finding[] => {
  const { sourceFile, findings } = parseSource(file, source);
  const check = (literal: ts.StringLiteral | ts.TemplateLiteral) => {
    const line = sourceFile.getLineAndCharacterOfPosition(literal.getStart(sourceFile)).line + 1;
    findings.push(...inSql(file, literalSql(literal, sourceFile), line));
  };
  const visit = (node: ts.Node) => {
    if (ts.isTaggedTemplateExpression(node) && !OTHER_TAGS.test(node.tag.getText(sourceFile))) check(node.template);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "unsafe") {
      const [first] = node.arguments;
      if (first && (ts.isStringLiteral(first) || ts.isTemplateLiteral(first))) check(first);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
};

export const rule: Rule = {
  name: "sql-number-separators",
  description: "SQL text writes numbers without digit separators, which PostgreSQL 15 cannot read",
  run: ({ workspaceRoot }) => {
    const files = ROOTS.flatMap((root) => listFiles(join(workspaceRoot, root), /\.(?:ts|tsx|sql)$/));
    return files.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      // Parsing every source takes long, and only one with a digit before an underscore can have a finding.
      if (!/\d_[\da-fA-F]|0[xXoObB]_/.test(source)) return [];
      return sourceFilePattern.test(file) ? sourceFindings(file, source) : inSql(file, source, 1);
    });
  },
};
