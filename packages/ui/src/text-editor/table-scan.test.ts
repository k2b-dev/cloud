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

Item | Price
--- | ---
Desk | 12
–5 € | [a]

a | b
| x | y |
| - | - |

- one | two
§ 12 <a@b.de> | \\| c
2. three | four
- | -

# Heading
| x | y |
| :- | -: |`;

/** A small generator with a fixed seed, so every run makes the same edits. */
const random = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pieces = [
  "a",
  "word ",
  " ",
  "|",
  "\n",
  "-",
  ":",
  "`",
  "```\n",
  "<",
  ">",
  "</div>",
  "\\",
  "#",
  "1.",
  "\t",
  "**",
  "é",
  "=",
  "\n\n",
  "–",
  "-5",
  "+",
  "|",
  " | ",
  "~",
  "@",
  "[a]:",
  "...",
  "_",
];

describe("tables followed through edits", () => {
  test.each([1, 2, 3, 4, 5, 6, 7, 8])("agree with a new reading of the whole text after random edits, seed %d", (seed) => {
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

  test("a paragraph that begins or ends on an empty line anywhere agrees with a new reading", () => {
    const lines = note.split("\n");
    let followed = 0;
    for (let at = 0; at <= lines.length; at++)
      for (const gap of [["", "", ""], ["", ""], ["words", "", ""], [""]])
        for (const words of ["a", "/", "/table", "12", "**b**"]) {
          const row = at + gap.lastIndexOf("", gap.length - 2);
          const doc = Text.of([...lines.slice(0, at), ...gap, ...lines.slice(at)]);
          const from = doc.line(Math.max(1, row + 1)).from;
          const typed = ChangeSet.of({ from, insert: words }, doc.length);
          const after = typed.apply(doc);
          for (const [changes, before, now] of [
            [typed, doc, after],
            [typed.invert(doc), after, doc],
          ] as const) {
            const moved = followTables(scanTables(before.toString()), changes, before, now);
            if (!moved) continue;
            followed++;
            expect(moved, JSON.stringify({ before: before.toString(), at, gap, words })).toEqual(scanTables(now.toString()));
          }
        }
    expect(followed).toBeGreaterThan(100);
  });

  test("typing in prose, in a list, in a heading and in a cell needs no new reading", () => {
    const doc = Text.of(note.split("\n"));
    const scan = scanTables(note);
    for (const at of ["words", "inside", "task", "Heading", "Desk", "12", "bold", "b |", "tail", "5 €", "pipe and", "a@b"]) {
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
  // A line is words unless it is block syntax itself, whatever it starts with.
  for (const words of [
    "– dash",
    "→ arrow",
    "… and so on",
    "€ 12",
    "+49 731",
    "-5 degrees",
    "--flag",
    "§ 12",
    "~5 people",
    "%done",
    "#12 is open",
    "@anna will call",
    "<a@b.de> wrote",
    "<3 it",
    ":) well",
    "=> next",
    "[^1]: A source",
    "$12 a month",
    "🎉 done",
    "} else {",
    "A or B | C",
    "if (a || b) {",
    "- A | B",
    "> | a | b |",
    "email <a@b.de> now",
  ])
    expect(edit(words, words.length, words.length, "x"), words).toBe("text");
  // The first words of a paragraph that touches no block, and their removal.
  expect(edit("One\n\n\n\n# Two", 5, 5, "/")).toBe("text");
  expect(edit("One\n\n\n# Two", 4, 4, "w")).toBe("text");
  expect(edit("One\n\nw\n\n# Two", 5, 6, "")).toBe("text");
  expect(edit("/", 1, 1, "t")).toBe("text");
  expect(edit("w", 0, 1, "")).toBe("text");
  // Each of these can make or end a block.
  expect(edit("One\n\n# Two", 4, 4, "w")).toBeNull();
  expect(edit("@name\n\n\n\n| a |\n| - |", 7, 7, "w")).toBeNull();
  expect(edit("- one\n\n\n\n  inside", 7, 7, "w")).toBeNull();
  expect(edit("One\n\n\n\n    code", 5, 5, "w")).toBeNull();
  expect(edit("| a |\n| - |\n\n", 12, 12, "w")).toBeNull();
  expect(edit("One\n\n\n\nTwo", 5, 5, "- ")).toBeNull();
  expect(edit("Some words", 4, 4, "\n")).toBeNull();
  expect(edit("one\ntwo", 3, 4, "")).toBeNull();
  expect(edit("word", 0, 0, "- ")).toBeNull();
  expect(edit("# One\nw", 6, 7, "")).toBeNull();
  expect(edit(":::note", 7, 7, "x")).toBeNull();
  expect(edit("@name", 5, 5, "x")).toBeNull();
  expect(edit("| - | - |", 3, 3, "-")).toBeNull();
  expect(edit("text </di", 9, 9, "v>")).toBeNull();
  expect(edit("text -->", 7, 8, "")).toBeNull();
  expect(edit("a  b", 2, 2, "|")).toBeNull();
  expect(edit("a | b\n- | -", 1, 1, "x")).toBeNull();
  expect(edit("-", 1, 1, "-")).toBeNull();
  expect(edit("``", 2, 2, "`")).toBeNull();
  expect(edit("~~~j", 4, 4, "s")).toBeNull();
  expect(edit("#", 1, 1, " ")).toBeNull();
  expect(edit("tag", 0, 0, "#")).toBeNull();
  expect(edit("12", 2, 2, ".")).toBeNull();
  expect(edit("<div", 4, 4, " ")).toBeNull();
  expect(edit("<div>", 4, 4, "x")).toBeNull();
  expect(edit("    | a", 7, 7, "|")).toBeNull();
});
