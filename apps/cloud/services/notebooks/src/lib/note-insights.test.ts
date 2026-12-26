import { describe, expect, test } from "bun:test";
import { renderNotebookBook } from "./book-renderer";
import {
  countWords,
  extractHeadingLines,
  extractOutline,
  extractTasks,
  extractTocFromMarkdown,
  hasOwnContents,
  headingAtLine,
  withoutCode,
} from "./note-insights";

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

test("tasks are read in their order, with their line and words, and never from a code block", () => {
  const markdown =
    "# Plan\n- [ ] Ask **Ada**\n  * [x] Order [lanterns](https://example.test)\n```\n- [ ] sample\n```\n1. [X] Pay\n- [ ]\n- [y] none";
  expect(extractTasks(markdown)).toEqual([
    { line: 2, text: "Ask Ada", done: false },
    { line: 3, text: "Order lanterns", done: true },
    { line: 7, text: "Pay", done: true },
    { line: 8, text: "", done: false },
  ]);
  expect(extractTasks("- [ ] one\r\n- [x] two").map((task) => task.line)).toEqual([1, 2]);
  expect(extractTasks(null)).toEqual([]);
});

test("a code block names no file and no note, and the lines keep their places", () => {
  const markdown = "a\n```md\n[x](attach://File01)\n```\n~~~~\n~~~\nnote://note01\n~~~~\n[y](attach://File02)";
  expect(withoutCode(markdown)).toBe("a\n\n\n\n\n\n\n\n[y](attach://File02)");
  expect(withoutCode(null)).toBe("");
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
