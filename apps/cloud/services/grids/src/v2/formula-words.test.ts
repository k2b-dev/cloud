import { describe, expect, test } from "bun:test";
import type { Formula } from "../engine/model";
import { FormulaWordsError, formulaWords, parseFormulaWords } from "./formula-words";

const labels = new Map([
  ["Menge", "qty"],
  ["Einzelpreis", "price"],
  ["Brutto", "gross"],
  ["Bezahlt", "paid"],
  ["Netto", "net"],
  ["USt-Satz", "vat_rate"],
  ["Netto gesamt", "net_total"],
]);
const names = new Map([...labels].map(([label, id]) => [id, label]));
const parse = (text: string) => parseFormulaWords(text, labels);
const fails = (text: string) => {
  try {
    parse(text);
    return "ok";
  } catch (error) {
    if (error instanceof FormulaWordsError) return error.code;
    throw error;
  }
};

describe("formula words", () => {
  test("the words of the field editor become the engine's tree", () => {
    expect(parse("Menge × Einzelpreis")).toEqual({ op: "mul", args: [{ ref: "qty" }, { ref: "price" }] });
    expect(parse("Brutto − Bezahlt")).toEqual({ op: "sub", args: [{ ref: "gross" }, { ref: "paid" }] });
    expect(parse("Netto * USt-Satz / 100")).toEqual({
      op: "div",
      args: [{ op: "mul", args: [{ ref: "net" }, { ref: "vat_rate" }] }, { const: "100" }],
    });
    expect(parse("Netto × 0,19")).toEqual({ op: "mul", args: [{ ref: "net" }, { const: "0.19" }] });
  });

  test("the longest name wins, also when a shorter one starts it; case does not matter", () => {
    expect(parse("Netto gesamt − Netto")).toEqual({ op: "sub", args: [{ ref: "net_total" }, { ref: "net" }] });
    expect(parse("brutto - bezahlt")).toEqual({ op: "sub", args: [{ ref: "gross" }, { ref: "paid" }] });
  });

  test("brackets, functions and conditions", () => {
    expect(parse("(Brutto − Bezahlt) × 2")).toEqual({
      op: "mul",
      args: [{ op: "sub", args: [{ ref: "gross" }, { ref: "paid" }] }, { const: "2" }],
    });
    expect(parse("max(Brutto − Bezahlt; 0)")).toEqual({
      op: "max",
      args: [{ op: "sub", args: [{ ref: "gross" }, { ref: "paid" }] }, { const: "0" }],
    });
    expect(parse("wenn(Bezahlt > Brutto; 0; Brutto − Bezahlt)")).toEqual({
      op: "if",
      cond: { op: "gt", args: [{ ref: "paid" }, { ref: "gross" }] },
      then: { const: "0" },
      else: { op: "sub", args: [{ ref: "gross" }, { ref: "paid" }] },
    });
  });

  test("unknown names and broken words are refused with a reason", () => {
    expect(fails("Menge × Rabatt")).toBe("name");
    expect(fails("Nettobetrag")).toBe("name");
    expect(fails("Menge ×")).toBe("expression");
    expect(fails("(Menge × Einzelpreis")).toBe("expression");
    expect(fails("Menge Einzelpreis")).toBe("expression");
    expect(fails("")).toBe("expression");
    expect(fails("wenn(Menge; 1; 2)")).toBe("expression");
  });

  test("printing and parsing give the same tree back", () => {
    const trees: Formula[] = [
      { op: "mul", args: [{ ref: "qty" }, { ref: "price" }] },
      { op: "sub", args: [{ ref: "gross" }, { op: "add", args: [{ ref: "paid" }, { ref: "net" }] }] },
      { op: "mul", args: [{ op: "add", args: [{ ref: "paid" }, { ref: "net" }] }, { const: "1.5" }] },
      { op: "div", args: [{ ref: "net" }, { op: "mul", args: [{ ref: "qty" }, { ref: "price" }] }] },
      { op: "add", args: [{ ref: "qty" }, { ref: "price" }, { ref: "net" }] },
      { op: "sub", args: [{ const: "0" }, { ref: "net" }] },
      { op: "min", args: [{ ref: "net" }, { const: "100" }, { ref: "gross" }] },
      {
        op: "if",
        cond: { op: "eq", args: [{ ref: "paid" }, { const: "0" }] },
        then: { ref: "gross" },
        else: { op: "sub", args: [{ ref: "gross" }, { ref: "paid" }] },
      },
    ];
    for (const tree of trees) expect(parse(formulaWords(tree, names))).toEqual(tree);
    expect(formulaWords(trees[1]!, names)).toBe("Brutto − (Bezahlt + Netto)");
    expect(formulaWords(trees[2]!, names)).toBe("(Bezahlt + Netto) × 1,5");
  });
});
