import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { isTestFile, listPackageFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const imports = /^import\s+(?!type\b)([^;]*?)\s+from\s+"marked";/gm;
const reader = /(?<!type )\b(?:Lexer|Marked|Tokenizer|lexer|marked|parse)\b/;
/** The pages and stand-ins for the tests of a package. */
const testFolder = /(?:^|\/)test\//;
const ownRule = /\b(?:markdownInfoBlocks|markdownTokenizer|withSigns)\b/;

/** A file outside the tests that reads Markdown with marked, but without our own rule for the signs of lists and quotes. */
export const checkSource = (file: string, source: string): Finding[] =>
  !isTestFile(file) &&
  !testFolder.test(file) &&
  [...source.matchAll(imports)].some(([, names]) => reader.test(names!)) &&
  !ownRule.test(source)
    ? [{ file, message: "add `markdownTokenizer` or `markdownInfoBlocks` from `@k2b/ui` to this reader" }]
    : [];

export const rule: Rule = {
  name: "markdown-signs",
  description: "Every reader of Markdown has our own rule for the signs of lists and quotes",
  run: async ({ workspaceRoot }) =>
    listPackageFiles(workspaceRoot, sourceFilePattern)
      .sort()
      .flatMap((path) => checkSource(relative(workspaceRoot, path), readFileSync(path, "utf8"))),
};
