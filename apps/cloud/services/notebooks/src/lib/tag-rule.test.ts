import { expect, test } from "bun:test";
import { relative, resolve } from "node:path";
import { noteTags } from "@k2b/editor/markdown/lib/note-tags";
import { TAG_CASES } from "@k2b/editor/markdown/lib/tags.fixture";
import { tagOccurrences } from "../frontend/lib/editor/tag-inline";
import { renderNotebookBook } from "./book-renderer";

// `packages/editor/src/markdown/lib/tags.ts` says what a tag is. These tests hold its readers to it and find a second rule.

const shownIn = (html: string) => [...new Set([...html.matchAll(/class="k2-ui nb-tag[^>]*><i>#<\/i>([^<]*)</g)].map((match) => match[1]!))];
const render = (markdown: string) => renderNotebookBook({ markdown, notebookId: "Book01", locale: "en" }).html;

test.each(TAG_CASES)("the editor, Book and the index read the same tags: %s", (_name, markdown, tags) => {
  expect([...new Set(tagOccurrences(markdown).map(({ name }) => name))]).toEqual([...tags]);
  expect(shownIn(render(markdown))).toEqual([...tags]);
  expect(noteTags(markdown)).toEqual([...tags]);
});

const root = resolve(import.meta.dir, "../../../../../..");
const RULE = ["packages/editor/src/markdown/lib/tags.ts"];
/** They read a "#" that starts no tag: the address of a heading. */
const OTHER_HASHES = ["packages/editor/src/markdown/lib/heading-anchors.ts"];

/** A pattern for "#" and a name: in a regular expression, in `new RegExp` and in SQL. Colours, character codes and headings are none. */
const PATTERN = /#\)?(?:\((?:\?:|\?<\w+>)?)*(?:\[(?!(?:(?:0-9|\\d)?a-f(?:A-F)?(?:0-9)?|Xx|(?:\\t| )+)\])[^\]]*\]|\\{1,2}p\{|\\{1,2}[wS])/;

const secondRules = (source: string) =>
  source
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line))
    .filter((line) => PATTERN.test(line))
    .map((line) => line.trim());

test("a second rule for tags is found", () => {
  for (const line of [
    "const TAG = /(^|\\s)#([a-zA-Z][\\w/-]*)/g;",
    'new RegExp("#(\\\\p{L}+)", "gu")',
    "text.match(/#\\w+/)",
    "text.match(/#(?:[a-z]+)/)",
    "text.match(/#(?<name>\\S+)/)",
    "sql`SELECT regexp_matches(content_md, '#([[:alpha:]]+)')`",
  ])
    expect(secondRules(line), line).toHaveLength(1);
  for (const line of [
    "/^#[0-9a-f]{6}$/i",
    "// like /#\\w+/",
    "href.startsWith(`#${id}`)",
    "/^#{1,6}\\s/",
    "/^#(?:[\\t ]+|$)/",
    "/&#[Xx][a-f0-9]+;/",
  ])
    expect(secondRules(line), line).toEqual([]);
});

test("only one place says what a tag is", async () => {
  const found: string[] = [];
  for (const folder of ["packages/editor/src/markdown", "apps/cloud/services/notebooks/src"])
    for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan({ cwd: resolve(root, folder), absolute: true })) {
      const path = relative(root, file);
      if (/\.(?:test|fixtures?)\.|harness|-fixture\./.test(path) || [...RULE, ...OTHER_HASHES].includes(path)) continue;
      for (const line of secondRules(await Bun.file(file).text())) found.push(`${path}: ${line}`);
    }
  // Ask `tags.ts` or `note-tags.ts` of `@k2b/editor/markdown/lib` instead of reading "#" again.
  expect(found).toEqual([]);
});
