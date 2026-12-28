import { describe, expect, test } from "bun:test";
import { renderNotebookBook } from "./book-renderer";
import { countWords, extractHeadingLines, extractOutline, extractTocFromMarkdown, hasOwnContents, headingAtLine } from "./note-insights";

describe("note insights", () => {
  test("code info strings cannot close fences or hide following headings", () => {
    const md = "```text\n```example\n# Hidden\n```\n# Visible";
    expect(extractTocFromMarkdown(md).map((item) => item.text)).toEqual(["Visible"]);
  });

  test("extracts only headings inside the selected depth", () => {
    expect(extractTocFromMarkdown("# One\n## Two\n### Three", { minDepth: 2, maxDepth: 2 })).toEqual([
      { level: 2, text: "Two", id: "two" },
    ]);
  });

  test("ignores headings inside code and directive fences", () => {
    const md = `# Visible
\`\`\`md
## Code
\`\`\`
:::query
# Query value
:::
## Also visible`;
    expect(extractTocFromMarkdown(md).map((item) => item.text)).toEqual(["Visible", "Also visible"]);
  });
});

test("each outline entry counts the tasks directly under its heading and fingerprints that text", () => {
  const today = `# Wareneingang
- [x] vor der ersten Überschrift
## Ablauf an Rampe 2
- [x] Lieferschein abgleichen
- [X] Ware prüfen
- [ ] Menge zählen
### Schäden melden
Text
## Rückfragen
* [ ] Einkauf fragen`;
  const outline = extractOutline(today);
  expect(outline.map(({ id, level, text, tasks }) => ({ id, level, text, tasks }))).toEqual([
    { id: "wareneingang", level: 1, text: "Wareneingang", tasks: { done: 1, total: 1 } },
    // a sub-heading's tasks belong to the sub-heading, not to the one above it
    { id: "ablauf-an-rampe-2", level: 2, text: "Ablauf an Rampe 2", tasks: { done: 2, total: 3 } },
    { id: "schden-melden", level: 3, text: "Schäden melden", tasks: { done: 0, total: 0 } },
    { id: "rckfragen", level: 2, text: "Rückfragen", tasks: { done: 0, total: 1 } },
  ]);
  // a changed section changes its digest only; blank lines around a section's text change nothing
  const yesterday = extractOutline(today.replace("Text", "Alter Text").replace("## Rückfragen", "\n## Rückfragen\n"));
  expect(outline.map((item) => item.digest === yesterday.find((old) => old.id === item.id)?.digest)).toEqual([true, true, false, true]);
  expect(extractOutline(null)).toEqual([]);
});

/** Headings as people write them, with what the drawn one says. */
const WRITTEN: [source: string, words: string][] = [
  ["## snake_case_name", "snake_case_name"],
  ["## See [Harbour](https://example.test/a_b) now", "See Harbour now"],
  ["## See [Harbour][h] now", "See Harbour now"],
  ["## R&amp;D &euro; &Uuml; &#8364; &copy; &nosuch;", "R&D € Ü € © &nosuch;"],
  ["## 1\\. Start \\*now\\*", "1. Start *now*"],
  ["## Closing ##", "Closing"],
  ["  ## Indented", "Indented"],
  ["Underlined\n---", "Underlined"],
  ["Two words\n  ===", "Two words"],
  ["## Cost $a_b$ and \\(x\\)", "Cost a_b and x"],
  ["## For #team/north now", "For #team/north now"],
  ["## ![A *plan*](attach://File01 =200x) here", "A plan here"],
  ["## ![Map](https://example.test/map.png)", "Map"],
  ["## [Secret](note://Note02) and [](note://Note02#goal)", "Secret and"],
  ["## **Bold** _soft_ ~~old~~ ==new== H~2~O m^2^", "Bold soft old new H2O m2"],
  ["## `a_b &amp; *c*`", "a_b &amp; *c*"],
  ["## <b>Tag</b> a -> b", "<b>Tag</b> a -> b"],
];

test("a heading reads as it is drawn, in the editor and in Book", () => {
  for (const [source, words] of WRITTEN) {
    const markdown = `Text\n\n${source}\n\nMore\n\n[h]: https://example.test/h`;
    expect(extractHeadingLines(markdown).map(({ text, line }) => [text, line])).toEqual([[words, 3]]);
    const book = renderNotebookBook({ markdown, notebookId: "book01", noteId: "note01", locale: "en" });
    expect(book.headings.map(({ text, line }) => [text, line])).toEqual([[words, 3]]);
  }
});

test("a line of dashes is no heading below a blank line, a list, a table, code, or a front matter", () => {
  const texts = [
    "Text\n\n---",
    "- item\n---",
    "| a | b |\n| - | - |\n| 1 | 2 |\n---",
    "```\ncode\n---\n```",
    "> quote\n---",
    "---\ntitle: x\n---\nText",
  ];
  for (const text of texts) expect(extractHeadingLines(text)).toEqual([]);
  // a note that begins with a line keeps its headings
  expect(extractHeadingLines("---\n\n# Monday\n\n---\n\n# Tuesday").map(({ text }) => text)).toEqual(["Monday", "Tuesday"]);
  // a heading of two lines begins at its first one
  expect(extractHeadingLines("# One\nfirst\nsecond\n---").map(({ text, line }) => [text, line])).toEqual([
    ["One", 1],
    ["first second", 2],
  ]);
});

test("line-to-heading mapping shares TOC ids and skips literal headings", () => {
  const markdown = "Intro\n# First\nbody\n```md\n# Hidden\n```\n:::query\n# Also hidden\n:::\n## First\nTail";
  const headings = extractHeadingLines(markdown);
  expect(headings.map(({ line, id }) => ({ line, id }))).toEqual([
    { line: 2, id: "first" },
    { line: 10, id: "first-1" },
  ]);
  expect(headings.map(({ line: _line, ...item }) => item)).toEqual(extractTocFromMarkdown(markdown));
  expect(headingAtLine(headings, 1)).toBeNull();
  expect(headingAtLine(headings, 2)?.id).toBe("first");
  expect(headingAtLine(headings, 9)?.id).toBe("first");
  expect(headingAtLine(headings, 10)?.id).toBe("first-1");
  expect(headingAtLine(headings, 99)?.id).toBe("first-1");
  expect(headingAtLine([], 1)).toBeNull();
});

test("the length counts words, not marks", () => {
  expect(countWords("# Plan\n\n- [ ] Ask the office | 3 lanterns\n---")).toBe(6);
  expect(countWords(null)).toBe(0);
});

test("a text has its own contents exactly when Book draws them", () => {
  const drawn = [
    ":::toc\n:::",
    "  :::toc  \n  :::",
    ":::toc\r\n:::",
    ":::toc\nmin-depth: 2\n:::",
    "```md\n:::toc\n:::\n```\n\n:::toc\n:::",
  ];
  const example = [
    "```md\n:::toc\n:::\n```",
    "~~~~\n~~~\n:::toc\n:::\n~~~~",
    "    :::toc\n    :::",
    "- Write\n  :::toc\n  :::",
    ":::query\n:::toc\n:::",
    "Write :::toc in a line",
  ];
  // The text shows these as they are or with a message, never as contents.
  const broken = [":::toc", ":::toc\nmax-depth: 42\n:::", ":::toc now\n:::", "::: toc\n:::", ":::tochter\n:::"];
  for (const [blocks, own] of [
    [drawn, true],
    [example, false],
    [broken, false],
  ] as const)
    for (const block of blocks) {
      const markdown = `# Plan\n\n${block}\n\n## One`;
      expect([block, hasOwnContents(markdown)]).toEqual([block, own]);
      expect([block, renderNotebookBook({ markdown, notebookId: "ABC123", locale: "en" }).html.includes("notebook-book-toc")]).toEqual([
        block,
        own,
      ]);
    }
  expect(hasOwnContents(null)).toBe(false);
});
