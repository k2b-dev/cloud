import { expect, test } from "bun:test";
import { accentStripesIn } from "./accent-stripes";

const lines = (file: string, source: string) => accentStripesIn(file, source).map((hit) => [hit.line, hit.message.split(":")[0]]);

test("red: a coloured or thick rule at the start of a box, as a border, an inset shadow or a utility", () => {
  expect(
    lines(
      "a.css",
      [
        ".doc-lead { border-left: 4px solid var(--k2b-action); }",
        ".diff-line[data-marked] { box-shadow: inset 3px 0 0 var(--k2b-action); }",
        ".thread[data-writing] { border-inline-start: 2px solid var(--k2b-edge-focus); }",
        ".callout { @apply border-l-4 border-blue-500 pl-3; }",
        ".band { --edge: inset 3px 0 0 var(--c); }",
      ].join("\n"),
    ),
  ).toEqual([
    [1, ".doc-lead sets border-left"],
    [2, ".diff-line[data-marked] sets box-shadow"],
    [3, ".thread[data-writing] sets border-inline-start"],
    [4, ".callout applies border-l-4"],
    [5, ".band sets --edge"],
  ]);
  expect(lines("Row.tsx", 'export const A = () => <div class="border-l-4 border-blue-500 pl-3">x</div>;')).toEqual([
    [1, "a class list uses border-l-4"],
  ]);
});

test("green: a quote's 2 px neutral rule, hairlines, focus rings, and an exception with its reason", () => {
  expect(
    lines(
      "b.css",
      [
        ".prose blockquote { border-inline-start: 2px solid var(--k2b-border-strong); }",
        ".md-quote { box-shadow: inset 2px 0 0 var(--color-zinc-300); }",
        ".assistant :where(blockquote) { @apply border-l-2 border-zinc-300 pl-3; }",
        ".seam { border-left: 1px solid var(--k2-line); }",
        ".row:focus-visible { box-shadow: inset 2px 2px 0 var(--k2-blue), inset 0 -2px 0 var(--k2-blue); }",
        "/* accent-stripes: allow the caret of a text cursor */",
        ".cm-cursor { border-left: 2px solid var(--k2b-action); }",
      ].join("\n"),
    ),
  ).toEqual([]);
  // a quote with a thick rule is no exception
  expect(lines("c.css", ".prose blockquote { border-inline-start: 3px solid var(--k2b-border-strong); }")).toEqual([
    [1, ".prose blockquote sets border-inline-start"],
  ]);
});
