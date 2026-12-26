import { describe, expect, test } from "bun:test";
import { ChangeSet, Text } from "@codemirror/state";
import { lineEdit, scanTables } from "./markdown-table";
import { followTables, sameTable } from "./table-scan";

const note = `Intro with words

| Item | Price | Total |
| --- | ---: | :---: |
| Desk | 12 | =Price * 2 |
| Lamp \\| shade | 3 | **bold** |

Some prose, a | pipe and \`code | span\`.

- first
  1. inside
- [ ] task

> | quoted | table |
> | --- | --- |

\`\`\`md
| no | table |
| -- | -- |
\`\`\`

<div>
| html |
| ---- |
</div>

| A |
| - |
| b |
tail without a pipe

| broken | separator |
| nothing here |

# Heading
| x | y |
| :- | -: |`;

/** A small generator with a fixed seed, so every run makes the same edits. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pieces = ["a", "word ", " ", "|", "\n", "-", ":", "`", "```\n", "<", ">", "</div>", "\\", "#", "1.", "\t", "**", "é", "=", "\n\n"];

describe("tables followed through edits", () => {
  test.each([1, 2, 3, 4])("agree with a new reading of the whole text after random edits, seed %d", (seed) => {
    const next = random(seed);
    let doc = Text.of(note.split("\n"));
    let scan = scanTables(doc.toString());
    let followed = 0;
    for (let step = 0; step < 1_500; step++) {
      if (step % 150 === 0) {
        doc = Text.of(note.split("\n"));
        scan = scanTables(doc.toString());
      }
      const from = Math.floor(next() * (doc.length + 1));
      const to = next() < 0.6 ? from : Math.min(doc.length, from + Math.floor(next() * 4));
      // Mostly letters, as in real typing, so that many edits are followed.
      const insert = next() < 0.6 ? "abc xyz"[Math.floor(next() * 7)]! : pieces[Math.floor(next() * pieces.length)]!;
      const changes = ChangeSet.of({ from, to, insert }, doc.length);
      const after = changes.apply(doc);
      const fresh = scanTables(after.toString());
      const moved = followTables(scan, changes, doc, after);
      if (moved) {
        followed++;
        expect(moved, JSON.stringify({ before: doc.toString(), from, to, insert })).toEqual(fresh);
      }
      doc = after;
      scan = moved ?? fresh;
    }
    expect(followed).toBeGreaterThan(100);
  });

  test("typing in prose, in a list, in a heading and in a cell needs no new reading", () => {
    const doc = Text.of(note.split("\n"));
    const scan = scanTables(note);
    for (const at of ["words", "inside", "task", "Heading", "Desk", "12", "bold", "b |"]) {
      const from = note.indexOf(at) + 1;
      const changes = ChangeSet.of({ from, insert: "x" }, doc.length);
      expect(followTables(scan, changes, doc, changes.apply(doc)), at).not.toBeNull();
    }
  });

  test("a table that only moved is the same table; a changed cell or alignment is not", () => {
    const [table] = scanTables("| A | B |\n| - | - |\n| 1 | 2 |").tables;
    expect(sameTable(table!, scanTables("New line\n\n| A | B |\n| - | - |\n| 1 | 2 |").tables[0]!)).toBe(true);
    expect(sameTable(table!, scanTables("| A | B |\n| - | - |\n| 1 | 3 |").tables[0]!)).toBe(false);
    expect(sameTable(table!, scanTables("| A | B |\n| - | -: |\n| 1 | 2 |").tables[0]!)).toBe(false);
  });
});

test("only an edit of words inside one line counts as a line edit", () => {
  const edit = (before: string, from: number, to: number, insert: string) => {
    const doc = Text.of(before.split("\n"));
    const changes = ChangeSet.of({ from, to, insert }, doc.length);
    return lineEdit(changes, doc, changes.apply(doc))?.kind ?? null;
  };
  expect(edit("Some words", 4, 4, "x")).toBe("text");
  expect(edit("- item", 6, 6, "s")).toBe("text");
  expect(edit("| a | b |", 3, 3, "x")).toBe("row");
  // Each of these can make or end a block.
  expect(edit("Some words", 4, 4, "\n")).toBeNull();
  expect(edit("one\ntwo", 3, 4, "")).toBeNull();
  expect(edit("word", 0, 0, "- ")).toBeNull();
  expect(edit("w", 0, 1, "")).toBeNull();
  expect(edit(":::note", 7, 7, "x")).toBeNull();
  expect(edit("@name", 5, 5, "x")).toBeNull();
  expect(edit("| - | - |", 3, 3, "-")).toBeNull();
  expect(edit("text </di", 9, 9, "v>")).toBeNull();
});
