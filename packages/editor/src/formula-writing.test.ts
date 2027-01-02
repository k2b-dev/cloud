import { describe, expect, test } from "bun:test";
import { findTables } from "@k2b/ui/text-editor/model";
import { formulaCollection } from "./formula-collection.fixture";
import { parseFormula, readFormula } from "./formula-syntax";
import { pointInFormula, readTableFormula } from "./formula-writing";

const tableOf = (rows: string[][]) =>
  findTables([rows[0]!, rows[0]!.map(() => "---"), ...rows.slice(1)].map((row) => `| ${row.join(" | ")} |`).join("\n"))[0]!;
const costs = tableOf([
  ["Item", "Amount", "Unit price", "E"],
  ["Booth", "24", "165", "1"],
  ["Wood", "18", "32", "2"],
  ["Carpet", "6", "18", "3"],
]);
/** What each word of a formula in row 3 means, as `word A1:B2`. */
const meant = (text: string) =>
  readTableFormula(text, costs, 2).map(({ from, to, area: { r0, r1, c0, c1 } }) => {
    const corner = (r: number, c: number) => `${"ABCD"[c]}${r + 1}`;
    return `${text.slice(from, to)} ${corner(r0, c0)}${r0 === r1 && c0 === c1 ? "" : `:${corner(r1, c1)}`}`;
  });

describe("the cells behind a formula", () => {
  test("names, addresses and ranges lead to their cells, also when the formula is not finished", () => {
    for (const [formula, cells] of [
      ["=B2*C3", ["B2 B2", "C3 C3"]],
      ["=Amount", ["Amount B3"]],
      ["=SUM(Amount)", ["Amount B2:B4"]],
      ["=SUM(Amount", ["Amount B2:B4"]],
      ["=SUM(amount+1", ["amount B3"]],
      ["=SUM(`Unit price`) + B", ["`Unit price` C2:C4", "B B3"]],
      // A title wins over a letter.
      ["=E", ["E D3"]],
      ["=SUM(C4:B2", ["C4:B2 B2:C4"]],
      ["=SUM(B2:", ["B2 B2"]],
      ["=SUMIF(B:B, C2, ", ["B:B B2:B4", "C2 C2"]],
      ['=IF(B2 > 1, "C3", $C$3', ["B2 B2", "$C$3 C3"]],
      ["=B2 ? C3", ["B2 B2", "C3 C3"]],
      // No cell of this table.
      ["=B9 + Z1 + Nothing + #REF! + A1", ["A1 A1"]],
      ['="B2', []],
      ["B2", []],
      ["=", []],
    ] as const)
      expect({ formula, cells: meant(formula) }).toEqual({ formula, cells: [...cells] });
  });

  test("an unfinished formula reads its words as the finished one does", () => {
    let compared = 0;
    for (const { formulas } of formulaCollection())
      for (const { source } of formulas) {
        const parsed = parseFormula(source);
        if (parsed.kind === "error") continue;
        // One more operator makes it unfinished and changes nothing in front of it.
        const now = readFormula(`${source}+`).references;
        const words = (references: typeof now) => references.map(({ kind, from, to, list }) => ({ kind, from, to, list: !!list }));
        // A lone argument in parentheses of its own is the one thing that only the whole grammar tells.
        if (/[(,;]\s*\(\s*[\w`$:]+\s*\)\s*[),;]/.test(source)) continue;
        expect({ source, words: words(now) }).toEqual({ source, words: words(parsed.references) });
        compared += parsed.references.length;
      }
    expect(compared).toBeGreaterThan(100);
  });
});

/** `|` is the caret, and `[` and `]` stand around a selection. */
const place = (marked: string) => {
  const from = marked.search(/[|[]/);
  const text = marked.replace(/[|[\]]/g, "");
  return { text, from, to: marked.includes("[") ? marked.indexOf("]") - 1 : from };
};
const pointAt = (marked: string, start: string, end = start, columns = false) => {
  const { text, from, to } = place(marked);
  const spot = (address: string) => ({ r: Number(address.slice(1)) - 1, c: address.charCodeAt(0) - 65 });
  return pointInFormula(text, { from, to }, costs, { start: spot(start), end: spot(end), columns, row: 2 });
};

describe("pointing at cells", () => {
  test("an address fits behind =, an operator, a parenthesis and a separator", () => {
    for (const marked of ["=|", "= |", "=1+|", "=B2&|", "=(|", "=SUM(|)", "=IF(B2>|, 1)", "=IF(B2,|", "=SUM([Column])", "=-|", "=1+| +2"])
      expect({ marked, address: pointAt(marked, "B2") }).toEqual({ marked, address: "B2" });
  });

  test("and nowhere else", () => {
    for (const marked of [
      "=5|",
      "=B|",
      "=B2|",
      "=(B2)|",
      "=SU|M(B2)",
      "=|B2",
      "=|SUM(B2)",
      '="a|',
      '="a|b"',
      '="a"|',
      "=`Unit|",
      "=1,|",
      "=#REF!|",
      "=1 |",
      "|=1",
      "text|",
    ])
      expect({ marked, address: pointAt(marked, "B2") }).toEqual({ marked, address: null });
  });

  test("a range goes from its upper left cell to its lower right one", () => {
    expect(pointAt("=SUM(|", "C4", "B2")).toBe("B2:C4");
    expect(pointAt("=SUM(|", "C4", "C4")).toBe("C4");
    // The other end of a range that the person began to type.
    expect(pointAt("=SUM(B2:|", "C4")).toBe("C4");
    expect(pointAt("=SUM(B:|", "C4")).toBe(null);
    expect(pointAt("=SUM(B:|", "C1", "C1", true)).toBe("C");
    expect(pointAt("=SUM(B2:|", "C1", "C1", true)).toBe(null);
  });

  test("a column is its range inside a function for many cells, and its cell in this row elsewhere", () => {
    expect(pointAt("=SUM(|", "B1", "B1", true)).toBe("B:B");
    expect(pointAt("=SUM(|", "C1", "A1", true)).toBe("A:C");
    expect(pointAt("=|", "B1", "B1", true)).toBe("B");
    expect(pointAt("=ROUND(|", "B1", "B1", true)).toBe("B");
    const titled = tableOf([
      ["B2", "A"],
      ["1", "2"],
    ]);
    const target = { start: { r: 1, c: 1 }, end: { r: 1, c: 1 }, row: 1 };
    expect(pointInFormula("=", { from: 1, to: 1 }, titled, { ...target, columns: false })).toBe("$B$2");
    const first = { start: { r: 0, c: 0 }, end: { r: 0, c: 0 }, row: 1 };
    expect(pointInFormula("=", { from: 1, to: 1 }, titled, { ...first, columns: true })).toBe("$A$2");
  });
});
