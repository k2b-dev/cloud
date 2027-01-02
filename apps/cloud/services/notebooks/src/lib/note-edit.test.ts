import { describe, expect, test } from "bun:test";
import { applyNoteEdits, NoteEditError, noteContentHash, summarizeNoteEditBlocks } from "./note-edit";

const source = `# Note

Intro

@ideas
| Idea | Status |
|---|---|
| CLI | open |

@tasks
- [ ] first
- [ ] second

@log
## Log
Old entry
`;

describe("note edit", () => {
  test("replaces 1-based line ranges", () => {
    const result = applyNoteEdits(source, [{ kind: "replace-lines", startLine: 3, endLine: 3, content: "Updated intro" }]);
    expect(result.content).toContain("Updated intro\n\n@ideas");
    expect(result.content).not.toContain("\nIntro\n");
  });

  test("inserts after a 1-based line", () => {
    const result = applyNoteEdits("# A\nB", [{ kind: "insert-after-line", line: 1, content: "middle" }]);
    expect(result.content).toBe("# A\nmiddle\nB");
  });

  test("replaces a named block body while preserving the handle", () => {
    const result = applyNoteEdits(source, [
      {
        kind: "replace-block",
        name: "ideas",
        type: "table",
        content: "| Idea | Status |\n|---|---|\n| Robust CLI | done |",
      },
    ]);
    expect(result.content).toContain("@ideas\n| Idea | Status |\n|---|---|\n| Robust CLI | done |\n\n@tasks");
  });

  test.each(["- Item", "- Item\nmore words", "1. Item", "> Quote", "> [!note] Box"])(
    "a table with a name right below %j is no named block, and no edit finds it",
    (above) => {
      const ideas = "@ideas\n| Idea | Status |\n|---|---|\n| CLI | open |";
      const kinds = ["replace-block", "append-block", "prepend-block"] as const;
      const edit = (content: string, kind: (typeof kinds)[number]) =>
        applyNoteEdits(content, [{ kind, name: "ideas", content: "| Mail | done |" }]);
      expect(summarizeNoteEditBlocks(`${above}\n${ideas}`)).toEqual([]);
      for (const kind of kinds) {
        expect(() => edit(`${above}\n${ideas}`, kind)).toThrow("Named block @ideas was not found.");
        expect(edit(`${above}\n\n${ideas}`, kind).changed).toBe(true);
      }
    },
  );

  test("appends to a named section", () => {
    const result = applyNoteEdits(source, [{ kind: "append-block", name: "log", type: "section", content: "New entry" }]);
    expect(result.content).toContain("Old entry\n\nNew entry");
  });

  test("returns 1-based block summaries with hashes", () => {
    const blocks = summarizeNoteEditBlocks(source);
    expect(blocks.map((block) => [block.name, block.type, block.line, block.startLine, block.endLine])).toEqual([
      ["ideas", "table", 5, 6, 8],
      ["tasks", "list", 10, 11, 12],
      ["log", "section", 14, 15, 17],
    ]);
    expect(blocks[0]?.hash).toMatch(/^sha256:/);
  });

  test("enforces content hash preconditions", () => {
    expect(() => applyNoteEdits(source, [{ kind: "append", content: "x" }], { ifContentHash: noteContentHash("different") })).toThrow(
      NoteEditError,
    );
  });

  test("enforces block hash preconditions", () => {
    const ideasHash = summarizeNoteEditBlocks(source).find((block) => block.name === "ideas")?.hash;
    const result = applyNoteEdits(source, [{ kind: "replace-block", name: "ideas", type: "table", content: "| Idea |\n|---|\n| ok |" }], {
      ifBlockHash: ideasHash,
    });
    expect(result.content).toContain("| ok |");
  });

  test("rejects ambiguous named block edits without an index", () => {
    const duplicated = `${source}\n@tasks\n- another\n`;
    expect(() => applyNoteEdits(duplicated, [{ kind: "append-block", name: "tasks", content: "- nope" }])).toThrow(NoteEditError);
  });
});

test("exact append joins JSON fragments byte-for-byte while default append keeps paragraphs", () => {
  const before = '# Map\n\n:::geo\n{"polyline6":"\\\\';
  const fragment = '😀\\\\","name":"東京"}\n:::\n';
  const exact = applyNoteEdits(before, [{ kind: "append", content: fragment, separator: "none" }], {
    ifContentHash: noteContentHash(before),
  });
  expect(exact.content).toBe(before + fragment);
  expect(exact.afterHash).toBe(noteContentHash(before + fragment));
  expect(applyNoteEdits("first", [{ kind: "append", content: "second" }]).content).toBe("first\n\nsecond");
  expect(applyNoteEdits("first\n", [{ kind: "append", content: "second" }]).content).toBe("first\nsecond");
  expect(applyNoteEdits("", [{ kind: "append", content: "second", separator: "none" }]).content).toBe("second");
  expect(() =>
    applyNoteEdits(before, [{ kind: "append", content: fragment, separator: "none" }], {
      ifContentHash: noteContentHash("external edit"),
    }),
  ).toThrow(NoteEditError);
});

describe("block hash", () => {
  const blocks = {
    table: ["| name | count |", "|------|-------|", "| nails | 4 |", "| screws | 8 |"],
    list: ["- one", "- two", "- three"],
    section: ["## Plan", "first step", "last step"],
    unknown: ["a plain paragraph"],
  };
  const note = (lines: readonly string[], end: string, eol = "\n") => ["# Title", "", "@target", ...lines].join(eol) + end;
  const hashOf = (content: string) => summarizeNoteEditBlocks(content)[0]!.hash;
  const replace = (content: string, ifBlockHash: string) =>
    applyNoteEdits(content, [{ kind: "replace-block", name: "target", content: "mine" }], { ifBlockHash });

  for (const [type, lines] of Object.entries(blocks)) {
    for (const eol of ["\n", "\r\n"]) {
      test(`covers every line of a ${type} block with ${JSON.stringify(eol)} line ends`, () => {
        const before = note(lines, "", eol);
        expect(summarizeNoteEditBlocks(before)[0]!.type).toBe(type as keyof typeof blocks);
        const hash = hashOf(before);
        expect(hashOf(note(lines, eol, eol))).toBe(hash);
        for (const [index, line] of lines.entries()) {
          if (line.startsWith("|---")) continue;
          // Appended text keeps the block of its type on every line.
          const changed = lines.with(index, `${line} changed |`);
          for (const end of ["", eol]) {
            expect(hashOf(note(changed, end, eol))).not.toBe(hash);
            expect(() => replace(note(changed, end, eol), hash)).toThrow("hash mismatch");
          }
        }
        expect(replace(before, hash).changed).toBe(true);
      });
    }
  }

  // A pattern that backtracks gives up on such a run and hashes the block with its blank lines at the end untrimmed.
  test.each([
    ["many Windows line ends", "\r\n", 40],
    ["30,000 plain line ends", "\n", 30_000],
  ])("keeps the hash of a section with many blank lines, with %s", (_name, eol, count) => {
    const section = ["## Plan", "first", ...Array.from({ length: count }, (_, i) => ["", "  ", "\t"][i % 3]), "last  "].join(eol);
    for (const end of ["", eol, "\n", `${eol} \t${eol}`]) {
      expect(hashOf(`@target${eol}${section}${end}`)).toBe(noteContentHash(`\0${section}`));
    }
  });

  test("notices a changed indentation of the first line", () => {
    expect(hashOf("@target\n  - one\n- two")).not.toBe(hashOf("@target\n- one\n- two"));
  });

  test("ignores changes outside of the block", () => {
    const list = "@target\n- one\n- two";
    expect(hashOf(`Intro\n\n${list}\n\nOutro`)).toBe(hashOf(list));
    const section = "@target\n## Plan\nstep";
    expect(hashOf(`${section}\n\n## Next\ntext`)).toBe(hashOf(section));
  });

  // The hash of a table, list or section used to cover the lines between its first and last line.
  test.each([
    ["@target\n- one\n- two\n- three", "- two"],
    ["@target\n- two", "- two"],
    ["@target\n- one", ""],
    ["@target\na plain paragraph", ""],
  ])("refuses a hash from before it covered the whole block: %j", (content, formerBody) => {
    expect(() => replace(content, noteContentHash(formerBody))).toThrow("hash mismatch");
  });
});
