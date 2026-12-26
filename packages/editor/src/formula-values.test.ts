/**
 * One rule for every function and operator that came with cell addresses, with every kind of value that a cell can hold
 * and with German and English numbers: a number is read as a comparison between two cells reads it, a text is written as
 * the cell shows it, and an empty cell is named as empty. What is expected comes from the lists below, which say what
 * each cell shows and which number a person reads in it.
 */
import { describe, expect, test } from "bun:test";
import { type EvalResult, evaluateFormula, formatValue } from "./formula";
import { formatFormulaError, renderPrettyTableHtml } from "./markdown/pretty-table";

type Kind = {
  name: string;
  cell: string;
  /** What the cell shows. */
  shows: string;
  /** The number a person reads in it. `unreadable`: it starts with a number and is not one, such as a date. */
  reads: number | "text" | "unreadable";
  /** Nothing but a number: a calculation can say whether it is zero. */
  whole?: boolean;
  /** The error that the cell shows instead of a value. */
  fails?: string;
};
type Language = { name: string; locale?: string; kinds: Kind[]; limits: { cell: string; reads: number }[] };

const others = (progress: string): Kind[] => [
  { name: "date", cell: "2026-10-12", shows: "2026-10-12", reads: "unreadable" },
  { name: "task", cell: "[x] Oak", shows: "[x] Oak", reads: "text" },
  { name: "progress", cell: "=PROGRESS(1, 2)", shows: "1/2", reads: "text" },
  { name: "progress with decimals", cell: "=PROGRESS(0.5, 2)", shows: progress, reads: "text" },
  { name: "ratio", cell: "=PROGRESS(0.5)", shows: "50%", reads: "text" },
  { name: "empty", cell: "", shows: "", reads: "text" },
  { name: "error", cell: "=1/0", shows: "", reads: "text", fails: "DIV_BY_ZERO" },
  { name: "text", cell: "Oak", shows: "Oak", reads: "text" },
];
const german = (long: string, short: string, progress: string): Omit<Language, "name"> => ({
  kinds: [
    { name: "plain", cell: "1500", shows: "1500", reads: 1500, whole: true },
    { name: "zero", cell: "0,00", shows: "0,00", reads: 0, whole: true },
    { name: "thousands", cell: "2.500", shows: "2.500", reads: 2500, whole: true },
    { name: "decimals", cell: "89,40", shows: "89,40", reads: 89.4, whole: true },
    { name: "thousands with decimals", cell: "1.234,50", shows: "1.234,50", reads: 1234.5, whole: true },
    { name: "calculated", cell: "=89.4 * 1.1", shows: long, reads: 89.4 * 1.1, whole: true },
    { name: "calculated with three decimals", cell: "=1.234 * 1", shows: short, reads: 1.234, whole: true },
    { name: "percentage", cell: "19%", shows: "19%", reads: 19 },
    { name: "currency", cell: "3.500 €", shows: "3.500 €", reads: 3500 },
    ...others(progress),
  ],
  limits: [
    { cell: "1.500", reads: 1500 },
    { cell: "250", reads: 250 },
    { cell: "1.234,50", reads: 1234.5 },
    { cell: "12,50", reads: 12.5 },
    { cell: "2.500 €", reads: 2500 },
  ],
});
const LANGUAGES: Language[] = [
  { name: "German", locale: "de", ...german("98,34", "1,234", "0,5/2") },
  // Chat and other places without a language show calculated numbers with a point beside German cells.
  { name: "German cells without a language", ...german("98.34", "1.234", "0.5/2") },
  {
    name: "English",
    locale: "en",
    kinds: [
      { name: "plain", cell: "1500", shows: "1500", reads: 1500, whole: true },
      { name: "zero", cell: "0.00", shows: "0.00", reads: 0, whole: true },
      { name: "thousands", cell: "2,500", shows: "2,500", reads: 2500, whole: true },
      { name: "decimals", cell: "89.40", shows: "89.40", reads: 89.4, whole: true },
      { name: "thousands with decimals", cell: "1,234.50", shows: "1,234.50", reads: 1234.5, whole: true },
      { name: "calculated", cell: "=89.4 * 1.1", shows: "98.34", reads: 89.4 * 1.1, whole: true },
      { name: "calculated with three decimals", cell: "=1.234 * 1", shows: "1.234", reads: 1.234, whole: true },
      { name: "percentage", cell: "19%", shows: "19%", reads: 19 },
      { name: "currency", cell: "$3,500", shows: "$3,500", reads: 3500 },
      ...others("0.5/2"),
    ],
    limits: [
      { cell: "1,500", reads: 1500 },
      { cell: "250", reads: 250 },
      { cell: "1,234.50", reads: 1234.5 },
      { cell: "12.50", reads: 12.5 },
      { cell: "$2,500", reads: 2500 },
    ],
  },
];

const SIGNS: Record<string, (a: number, b: number) => boolean> = {
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  "=": (a, b) => a === b,
  "<>": (a, b) => a !== b,
};
const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);

describe.each(LANGUAGES)("$name", ({ locale, kinds, limits }) => {
  // A names the row, B holds the kind of value, C the numbers that are searched, D and E are free for formulas.
  const headers = ["Name", "Value", "Number", "Made", "Read"];
  const tableWith = (made: (row: number) => string, read: (row: number) => string = () => "") =>
    kinds.map((kind, index) => [kind.name, kind.cell, limits[index]?.cell ?? "", made(index + 2), read(index + 2)]);
  const rows = tableWith(() => "");
  const evaluate = (source: string, table = rows): EvalResult =>
    evaluateFormula(source, { headers, rows: table, currentRow: table.length - 1, currentCol: 4, locale });
  const outcome = (result: EvalResult) => (result.kind === "ok" ? result.value : result.code);

  /** Every kind for which the formula shows something else than expected. */
  const wrong = (source: (cell: string, row: number) => string, expected: (kind: Kind) => unknown) =>
    kinds.flatMap((kind, index) => {
      const formula = source(`B${index + 2}`, index + 2);
      const result = evaluate(formula);
      const shown = outcome(result);
      const wanted = kind.fails ?? expected(kind);
      const same = typeof shown === "number" && typeof wanted === "number" ? Math.abs(shown - wanted) < 1e-9 : shown === wanted;
      const text =
        result.kind === "error" ? `${result.message} ${formatFormulaError(result, "de")} ${formatFormulaError(result, "en")}` : "";
      // Neither the inner form of a progress bar nor all digits of a calculated number may reach a person.
      return same && !/__progress|\d{10}/.test(text) ? [] : [{ kind: kind.name, formula, shown, wanted, text }];
    });
  const number = (calculate: (value: number) => unknown) => (kind: Kind) =>
    typeof kind.reads === "number" ? calculate(kind.reads) : "NON_NUMERIC";

  test("the lists say what the cells show", () => {
    const html = renderPrettyTableHtml({ headers, rows }, { locale: locale ?? "en" });
    const shown = [...html.matchAll(/<tr><td>.*?<\/td><td>(.*?)<\/td>/g)].map((match) => match[1]!.replace(/<[^>]*>/g, ""));
    expect(shown).toEqual(kinds.map((kind) => (kind.fails ? `⚠ ${kind.cell}` : kind.shows)));
  });

  test("&", () => {
    expect(
      wrong(
        (cell) => `=${cell} & "!"`,
        (kind) => `${kind.shows}!`,
      ),
    ).toEqual([]);
    expect(
      wrong(
        (cell) => `="!" & ${cell}`,
        (kind) => `!${kind.shows}`,
      ),
    ).toEqual([]);
  });

  test("JOIN", () => {
    // Like every function over a column, JOIN skips a cell whose own formula fails.
    const joined = kinds.filter((kind) => kind.shows !== "");
    expect(outcome(evaluate("=JOIN(B:B)"))).toBe(joined.map((kind) => kind.shows).join(", "));
    expect(outcome(evaluate('=JOIN(B:B, " / ")'))).toBe(joined.map((kind) => kind.shows).join(" / "));
  });

  test("a text of & or JOIN is read again as the number that it shows", () => {
    const numbers = kinds.flatMap((kind, index) => (typeof kind.reads === "number" && kind.whole ? [{ ...kind, row: index + 2 }] : []));
    for (const made of [(row: number) => `=B${row} & " kg"`, (row: number) => `="" & B${row}`, (row: number) => `=JOIN(B${row}:B${row})`]) {
      const table = tableWith(made, (row) => `=D${row} * 2`);
      const read = numbers.map(({ name, row }) => [name, outcome(evaluate(`=ROUND(E${row}, 6)`, table))]);
      expect(read).toEqual(numbers.map(({ name, reads }) => [name, Number(((reads as number) * 2).toFixed(6))]));
    }
  });

  test("= and <> are == and !=, and find the number of a cell", () => {
    expect(
      wrong(
        (cell) => `=${cell} = ${cell}`,
        () => 1,
      ),
    ).toEqual([]);
    for (const [index, kind] of kinds.entries()) {
      if (typeof kind.reads === "number") {
        expect(evaluate(`=B${index + 2} = ${kind.reads}`)).toEqual({ kind: "ok", value: 1 });
        expect(evaluate(`=B${index + 2} <> ${kind.reads}`)).toEqual({ kind: "ok", value: 0 });
      }
      for (const other of kinds.keys()) {
        expect(evaluate(`=B${index + 2} = B${other + 2}`)).toEqual(evaluate(`=B${index + 2} == B${other + 2}`));
        expect(evaluate(`=B${index + 2} <> B${other + 2}`)).toEqual(evaluate(`=B${index + 2} != B${other + 2}`));
      }
    }
  });

  test("^, ROUNDUP, ROUNDDOWN, PRODUCT and RANK", () => {
    expect(
      wrong(
        (cell) => `=${cell} ^ 2`,
        number((value) => value ** 2),
      ),
    ).toEqual([]);
    expect(
      wrong(
        (cell) => `=2 ^ (${cell} / 1000)`,
        number((value) => 2 ** (value / 1000)),
      ),
    ).toEqual([]);
    expect(wrong((cell) => `=ROUNDUP(${cell})`, number(Math.ceil))).toEqual([]);
    expect(wrong((cell) => `=ROUNDDOWN(${cell})`, number(Math.floor))).toEqual([]);
    const rank = (value: number) => 1 + limits.filter((limit) => limit.reads > value).length;
    expect(wrong((cell) => `=RANK(${cell}, C:C)`, number(rank))).toEqual([]);
    for (const [index, kind] of kinds.entries()) {
      // A function over many cells skips text and shows a number that it cannot read.
      const wanted = kind.reads === "unreadable" ? "NON_NUMERIC" : kind.reads === "text" ? 0 : kind.reads * 2;
      expect([kind.name, outcome(evaluate(`=PRODUCT(B${index + 2}:B${index + 2}) * 2`))]).toEqual([kind.name, wanted]);
    }
  });

  test("SUMIFS and COUNTIFS compare with a limit from a cell", () => {
    for (const [sign, compare] of Object.entries(SIGNS)) {
      const met = (value: number) => limits.map((limit) => limit.reads).filter((limit) => compare(limit, value));
      const expected = (count: (values: number[]) => number) => (kind: Kind) => {
        if (typeof kind.reads === "number") return count(met(kind.reads));
        if (sign === "=") return kind.shows === "" ? count(rows.slice(limits.length).map(() => 0)) : 0;
        if (sign === "<>") return count(limits.map((limit) => limit.reads));
        if (kind.shows === "") return "EMPTY_LIMIT";
        // A number is neither before nor after a date.
        return kind.name === "date" ? 0 : "NON_NUMERIC";
      };
      for (const condition of [(cell: string) => `"${sign}" & ${cell}`, (cell: string) => `CONCAT("${sign} ", ${cell})`]) {
        expect(
          wrong(
            (cell) => `=COUNTIFS(C:C, ${condition(cell)})`,
            expected((values) => values.length),
          ),
        ).toEqual([]);
        expect(wrong((cell) => `=SUMIFS(C:C, C:C, ${condition(cell)})`, expected(total))).toEqual([]);
      }
      // The same answer as the comparison of the two cells.
      for (const [index, kind] of kinds.entries()) {
        if (typeof kind.reads !== "number") continue;
        const each = limits.map((_, limit) => outcome(evaluate(`=C${limit + 2} ${sign} B${index + 2}`)));
        expect(outcome(evaluate(`=COUNTIFS(C:C, "${sign}" & B${index + 2})`))).toBe(total(each.map(Number)));
      }
    }
  });

  test("SUMIFS and COUNTIFS compare with a typed limit as the column writes its numbers", () => {
    for (const [sign, compare] of Object.entries(SIGNS))
      for (const { cell, reads } of [...limits, ...kinds.filter((kind) => !kind.cell.startsWith("="))]) {
        if (typeof reads !== "number") continue;
        const met = limits.map((limit) => limit.reads).filter((limit) => compare(limit, reads));
        for (const typed of [`${sign}${cell}`, `${sign} ${cell}`]) {
          expect([typed, outcome(evaluate(`=COUNTIFS(C:C, "${typed}")`))]).toEqual([typed, met.length]);
          expect([typed, outcome(evaluate(`=SUMIFS(C:C, C:C, "${typed}")`))]).toEqual([typed, total(met)]);
        }
      }
    expect(outcome(evaluate('=COUNTIFS(B:B, ">2026-10-11")'))).toBe(1);
    for (const sign of [">", ">=", "<", "<="]) {
      expect(outcome(evaluate(`=COUNTIFS(C:C, "${sign}")`))).toBe("EMPTY_LIMIT");
      expect(outcome(evaluate(`=COUNTIFS(C:C, "${sign}Oak")`))).toBe("NON_NUMERIC");
    }
  });

  test("LOOKUP finds every kind of value and gives it back", () => {
    expect(
      wrong(
        (cell) => `=LOOKUP(${cell}, B:B, A:A)`,
        (kind) => (kind.shows === "" ? "EMPTY_SEARCH" : kind.name),
      ),
    ).toEqual([]);
    expect(
      wrong(
        (cell, row) => `=LOOKUP(A${row}, A:A, B:B) & ""`,
        (kind) => kind.shows,
      ),
    ).toEqual([]);
    expect(
      wrong(
        (cell, row) => `=LOOKUP(A${row}, A:A, B:B) ^ 1`,
        number((value) => value),
      ),
    ).toEqual([]);
    expect(outcome(evaluate(`=LOOKUP(2500, B:B, A:A)`))).toBe("thousands");
    for (const kind of kinds)
      if (kind.whole && !kind.cell.startsWith("=")) expect(outcome(evaluate(`=LOOKUP("${kind.cell}", B:B, A:A)`))).toBe(kind.name);
    const missing = evaluate("=LOOKUP(B7, C:C, A:A)");
    expect(missing).toMatchObject({ code: "NOT_FOUND", message: `LOOKUP: "${kinds[5]!.shows}" was not found` });
  });

  test("IFS", () => {
    // As with IF: a number decides by itself, every other text is true unless it is empty.
    expect(
      wrong(
        (cell) => `=IFS(${cell}, 1, 0)`,
        (kind) => Number(kind.whole ? kind.reads !== 0 : kind.shows !== ""),
      ),
    ).toEqual([]);
    expect(
      wrong(
        (cell) => `=IFS(${cell}, 1, 0)`,
        (kind) => outcome(evaluate(`=IF(B${kinds.indexOf(kind) + 2}, 1, 0)`)),
      ),
    ).toEqual([]);
    expect(
      wrong(
        (cell) => `=IFS(1, ${cell}) & ""`,
        (kind) => kind.shows,
      ),
    ).toEqual([]);
  });

  test("dates", () => {
    const moved = (value: number) => new Date(Date.UTC(2026, 0, 1 + Math.trunc(value))).toISOString().slice(0, 10);
    expect(wrong((cell) => `=DATEADD("2026-01-01", ${cell})`, number(moved))).toEqual([]);
    for (const [source, wanted] of [
      ["DATEADD(?, 1)", "2026-10-13"],
      ["YEAR(?)", 2026],
      ["MONTH(?)", 10],
      ["DAY(?)", 12],
      ["WEEKDAY(?)", 1],
      ["WEEK(?)", 42],
    ] as const)
      expect(
        wrong(
          (cell) => `=${source.replace("?", cell)}`,
          (kind) => (kind.name === "date" ? wanted : kind.shows === "" ? "EMPTY_DATE" : "NOT_A_DATE"),
        ),
      ).toEqual([]);
  });
});

describe("messages", () => {
  const table = {
    headers: ["A", "B"],
    rows: [
      ["1", ""],
      ["2", "=PROGRESS(1, 4)"],
    ],
    currentRow: 0,
    currentCol: 0,
  };
  const message = (source: string, locale: string) => {
    const result = evaluateFormula(source, table);
    return result.kind === "error" ? formatFormulaError(result, locale) : formatValue(result.value);
  };

  test("an empty value is named as empty and never as the name of the function", () => {
    expect(message("=LOOKUP(B2, A:A, B:B)", "en")).toBe("The value to search for is empty");
    expect(message("=LOOKUP(B2, A:A, B:B)", "de")).toBe("Der gesuchte Wert ist leer");
    expect(message('=COUNTIFS(A:A, ">" & B2)', "en")).toBe("The value after “>” is empty");
    expect(message('=SUMIFS(A:A, A:A, "<=" & B2)', "de")).toBe("Der Wert hinter „<=“ ist leer");
    expect(message("=YEAR(B2)", "en")).toBe("The date is empty");
    expect(message("=DATEADD(B2, 1)", "de")).toBe("Das Datum ist leer");
  });

  test("a message names a progress bar as its cell shows it", () => {
    expect(message("=YEAR(B3)", "de")).toBe("„1/4“ ist kein Datum wie 2026-10-12");
    expect(message("=LOOKUP(B3, A:A, B:B)", "en")).toBe("“1/4” was not found");
  });

  test("a text that only looks like a progress bar is text", () => {
    expect(formatValue("__progress:1:%__", "de")).toBe("__progress:1:%__");
  });
});

describe("what stays", () => {
  const context = {
    headers: ["A", "B"],
    rows: [
      ["1.000", "=89.4 * 1.1"],
      ["1.234,50", "=PROGRESS(1, 2)"],
    ],
    currentRow: 1,
    currentCol: 1,
  };
  test("CONCAT, COUNTIF and SUMIF keep their results in every language", () => {
    for (const locale of [undefined, "en", "de"])
      for (const [source, value] of [
        ['=CONCAT(B2, " EUR")', "98.34000000000002 EUR"],
        ['=CONCAT(A2, " EUR") * 2', 2],
        ["=CONCAT(B3)", "__progress:0.5:1%2F2__"],
        ['=COUNTIF(A:A, "1.000")', 1],
        ['=COUNTIF(A:A, ">1.000")', 0],
        ["=SUMIF(A:A, A:A, 1000)", 1000],
        ["=LEN(B2)", 17],
      ] as const)
        expect([source, evaluateFormula(source, { ...context, locale })]).toEqual([source, { kind: "ok", value }]);
  });

  test("one table shown in two languages writes its texts in each of them", () => {
    const shown = (locale?: string) => evaluateFormula('=B2 & " EUR"', { ...context, locale });
    expect(shown("de")).toEqual({ kind: "ok", value: "98,34 EUR" });
    expect(shown("en")).toEqual({ kind: "ok", value: "98.34 EUR" });
    expect(shown()).toEqual({ kind: "ok", value: "98.34 EUR" });
    expect(shown("de")).toEqual({ kind: "ok", value: "98,34 EUR" });
  });
});
