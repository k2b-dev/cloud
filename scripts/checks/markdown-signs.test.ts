import { expect, test } from "bun:test";
import { checkSource } from "./markdown-signs";

const files = (source: string, file = "reader.ts") => checkSource(file, source).map(({ file }) => file);

test("reports a reader without our own rule for the signs of lists and quotes", () => {
  expect(files('import { Marked } from "marked";\nnew Marked();')).toEqual(["reader.ts"]);
  expect(files('import { Lexer, type Token } from "marked";\nLexer.lex("a");')).toEqual(["reader.ts"]);
  expect(files('import {\n  marked,\n  type Token,\n} from "marked";')).toEqual(["reader.ts"]);
});

test("accepts a reader with the rule and a file that only names types", () => {
  expect(
    files(
      'import { markdownTokenizer } from "@k2b/ui";\nimport { Marked } from "marked";\nnew Marked().setOptions({ tokenizer: markdownTokenizer() });',
    ),
  ).toEqual([]);
  expect(
    files('import { Marked } from "marked";\nimport { markdownInfoBlocks } from "@k2b/ui";\nnew Marked(markdownInfoBlocks());'),
  ).toEqual([]);
  expect(files('import type { MarkedExtension } from "marked";')).toEqual([]);
  expect(files('import { type Marked, type Token } from "marked";')).toEqual([]);
});

test("accepts the tests of a package", () => {
  const source = 'import { Lexer } from "marked";\nLexer.lex("a");';
  expect(files(source, "packages/ui/src/content/reader.test.ts")).toEqual([]);
  expect(files(source, "packages/ui/test/reader.client.tsx")).toEqual([]);
  expect(files(source, "packages/ui/src/test-results.ts")).toEqual(["packages/ui/src/test-results.ts"]);
});
