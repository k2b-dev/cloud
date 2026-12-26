import { expect, test } from "bun:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { createDomTestHarness } from "../../../ui/test/dom";
import { evaluateFormula } from "../formula";

// The controls behind the completions need a document when they load.
const bootstrap = createDomTestHarness();
const { tableFormulaCompletionSource } = await import("./table-formulas");
bootstrap.cleanup();

const suggestions = (locale: string) => {
  const dom = createDomTestHarness();
  document.documentElement.lang = locale;
  try {
    const doc = "| A |\n| --- |\n| = |";
    const at = doc.lastIndexOf("=") + 1;
    return tableFormulaCompletionSource(new CompletionContext(EditorState.create({ doc }), at, true))?.options ?? [];
  } finally {
    dom.cleanup();
  }
};
const added = "PRODUCT RANK SUMIFS COUNTIFS LOOKUP JOIN IFS ROUNDUP ROUNDDOWN DATEADD YEAR MONTH DAY WEEKDAY WEEK".split(" ");

test("every suggested function exists, and the new ones explain themselves with an example in both languages", () => {
  for (const locale of ["en", "de"]) {
    const options = suggestions(locale);
    const names = options.map((option) => option.label);
    expect(names).toEqual(expect.arrayContaining(added));
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      const result = evaluateFormula(`=${name}()`, { headers: ["A"], rows: [[""]], currentRow: 0, currentCol: 0 });
      expect({ name, unknown: result.kind === "error" && result.code === "UNKNOWN_FUNCTION" }).toEqual({ name, unknown: false });
    }
    for (const name of added) expect(options.find((option) => option.label === name)?.detail).toContain(`${name}(`);
  }
});

test("examples that name their result show the right one", () => {
  let checked = 0;
  for (const option of suggestions("en")) {
    const [, formula, expected] = /([A-Z]+\([^—]*\)) is ([\d.]+)$/.exec(option.detail ?? "") ?? [];
    if (!formula) continue;
    checked++;
    const result = evaluateFormula(`=${formula}`, { headers: ["A"], rows: [[""]], currentRow: 0, currentCol: 0 });
    expect({ formula, result }).toEqual({ formula, result: { kind: "ok", value: Number(expected) } });
  }
  expect(checked).toBe(5);
});
