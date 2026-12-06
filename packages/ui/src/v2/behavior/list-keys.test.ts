import { expect, test } from "bun:test";
import { listRows } from "./list-keys";

// The rows of a List as the keyboard walks them: the value as the key, the level (1 without), the nearest row above at a
// lower level as the parent, and a branch where the row says `aria-expanded`.
const row = (value: string | undefined, level?: number, expanded?: boolean) => ({
  dataset: { ...(value === undefined ? {} : { value }), ...(level === undefined ? {} : { level: String(level) }) },
  getAttribute: (name: string) => (name === "aria-expanded" && expanded !== undefined ? String(expanded) : null),
});

test("rows of a List: their parents follow from their levels, and a row without a value is skipped", () => {
  expect(
    listRows([
      row("holz", 1, true),
      row("laubholz", 2, true),
      row("eiche", 3),
      row(undefined, 3),
      row("nadelholz", 2),
      row("metall", undefined, false),
      row("stein"),
    ]),
  ).toEqual([
    { key: "holz", level: 1, parent: null, branch: true, expanded: true },
    { key: "laubholz", level: 2, parent: "holz", branch: true, expanded: true },
    { key: "eiche", level: 3, parent: "laubholz", branch: false, expanded: false },
    { key: "nadelholz", level: 2, parent: "holz", branch: false, expanded: false },
    { key: "metall", level: 1, parent: null, branch: true, expanded: false },
    { key: "stein", level: 1, parent: null, branch: false, expanded: false },
  ]);
});
