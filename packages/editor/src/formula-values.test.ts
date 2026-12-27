/**
 * Every function and operator that came with cell addresses, with every kind of value that a cell can hold and with
 * German and English numbers. What is expected comes from the lists below, which say what each cell shows and which
 * number a person reads in it.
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
type Language = { name: string; locale: string; kinds: Kind[]; limits: { cell: string; reads: number }[] };

/** `thousands` is what the third kind of the language shows, in B4. */
const others = (progress: string, thousands: string): Kind[] => [
  { name: "date", cell: "2026-10-12", shows: "2026-10-12", reads: "unreadable" },
  { name: "task", cell: "[x] Oak", shows: "[x] Oak", reads: "text" },
  { name: "progress", cell: "=PROGRESS(1, 2)", shows: "1/2", reads: "text" },
  { name: "progress with decimals", cell: "=PROGRESS(0.5, 2)", shows: progress, reads: "text" },
  { name: "ratio", cell: "=PROGRESS(0.5)", shows: "50%", reads: "text" },
  { name: "empty", cell: "", shows: "", reads: "text" },
  { name: "error", cell: "=1/0", shows: "", reads: "text", fails: "DIV_BY_ZERO" },
  { name: "text", cell: "Oak", shows: "Oak", reads: "text" },
  { name: "Markdown", cell: "**Oak**", shows: "Oak", reads: "text" },
  { name: "passed on", cell: '=IF(1, B4, "")', shows: thousands, reads: 2500, whole: true },
  { name: "passed on by its address", cell: "=B4", shows: thousands, reads: 2500, whole: true },
];
/** Texts that another function wrote. A function writes a decimal point, whatever the table does. */
const written: Kind[] = [
  { name: "a unit added by a function", cell: '=CONCAT(2.5 * 4.95, " kg")', shows: "12.375 kg", reads: 12.375 },
  { name: "a number written by a function", cell: "=TRIM(2.5 * 4.95)", shows: "12.375", reads: 12.375, whole: true },
  { name: "a unit removed by a function", cell: '=REPLACE("12.375 kg", " kg", "")', shows: "12.375", reads: 12.375, whole: true },
];
const LANGUAGES: Language[] = [
  {
    name: "German",
    locale: "de",
    kinds: [
      { name: "plain", cell: "1500", shows: "1500", reads: 1500, whole: true },
      { name: "zero", cell: "0,00", shows: "0,00", reads: 0, whole: true },
      { name: "thousands", cell: "2.500", shows: "2.500", reads: 2500, whole: true },
      { name: "decimals", cell: "89,40", shows: "89,40", reads: 89.4, whole: true },
      { name: "thousands with decimals", cell: "1.234,50", shows: "1.234,50", reads: 1234.5, whole: true },
      { name: "calculated", cell: "=89.4 * 1.1", shows: "98,34", reads: 89.4 * 1.1, whole: true },
      { name: "calculated with three decimals", cell: "=1.234 * 1", shows: "1,234", reads: 1.234, whole: true },
      { name: "percentage", cell: "19%", shows: "19%", reads: 19 },
      { name: "currency", cell: "3.500 €", shows: "3.500 €", reads: 3500 },
      ...written,
      ...others("0,5/2", "2.500"),
    ],
    limits: [
      { cell: "1.500", reads: 1500 },
      { cell: "250", reads: 250 },
      { cell: "1.234,50", reads: 1234.5 },
      { cell: "12,50", reads: 12.5 },
      { cell: "12,375", reads: 12.375 },
    ],
  },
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
      ...written,
      ...others("0.5/2", "2,500"),
    ],
    limits: [
      { cell: "1,500", reads: 1500 },
      { cell: "250", reads: 250 },
      { cell: "1,234.50", reads: 1234.5 },
      { cell: "12.50", reads: 12.5 },
      { cell: "12.375", reads: 12.375 },
    ],
  },
];

describe.each(LANGUAGES)("$name", ({ locale, kinds, limits }) => {
  // A names the row, B holds the kind of value, C the numbers that are searched. The formulas stand in D.
  const headers = ["Name", "Value", "Number", "Result"];
  const rows = kinds.map((kind, index) => [kind.name, kind.cell, limits[index]?.cell ?? "", ""]);
  const evaluate = (source: string): EvalResult => evaluateFormula(source, { headers, rows, currentRow: rows.length - 1, currentCol: 3 });
  const outcome = (result: EvalResult) => (result.kind === "ok" ? result.value : result.code);

  /** Every kind for which the formula shows something else than expected. */
  const wrong = (source: (cell: string) => string, expected: (kind: Kind) => unknown) =>
    kinds.flatMap((kind, index) => {
      const formula = source(`B${index + 2}`);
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
    const html = renderPrettyTableHtml({ headers, rows }, { locale });
    const shown = [...html.matchAll(/<tr><td>.*?<\/td><td>(.*?)<\/td>/g)].map((match) => match[1]!.replace(/<[^>]*>/g, ""));
    expect(shown).toEqual(kinds.map((kind) => (kind.fails ? `⚠ ${kind.cell}` : kind.shows)));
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

  test("a number in the header is read like one in the first row", () => {
    const typed = [
      ...kinds.map((kind) => kind.cell),
      ...limits.map((limit) => limit.cell),
      "1.000",
      "1,000",
      "1.000 €",
      "1,500 kg",
      "12.10.2026",
    ]
      // A title is never a formula.
      .filter((cell) => !cell.startsWith("="));
    const decimals = locale === "de" ? "2,50" : "2.50";
    const outcomes = (texts: string[], below: string[][], header: boolean) => {
      // Column C has no decimals of its own. Without a header the same texts stand in the first row.
      const table = header ? { headers: texts, rows: below } : { headers: ["", "", "", ""], rows: [texts, ...below] };
      const first = header ? 1 : 2;
      return [
        "C? * 2",
        "C? = 1000",
        "C? >= 1000",
        "SUM(A?:C?)",
        "RANK(C?, A?:C?)",
        'IFS(C? >= 1000, "much", "little")',
        "C? ^ 2",
        "TRIM(C?) * 2",
        "ROUNDUP(C?)",
      ].map((source) => {
        const result = evaluateFormula(`=${source.replaceAll("?", String(first))}`, {
          ...table,
          currentRow: table.rows.length - 1,
          currentCol: 3,
        });
        // The place of the cell in the message is another one.
        return result.kind === "ok" ? result.value : [result.code, result.unread?.text, result.unread?.either];
      });
    };
    for (const cell of typed)
      for (const [name, texts, below] of [
        ["decimals below", ["Amount", "100", cell, ""], [["Price", decimals, "7", ""]]],
        ["decimals in the header", ["Amount", decimals, cell, ""], [["Price", "3", "7", ""]]],
        ["no decimals", ["Amount", "100", cell, ""], [["Price", "3", "7", ""]]],
        ["both kinds of decimals", ["Amount", "1,5", cell, ""], [["Price", "2.5", "7", ""]]],
      ] as const)
        expect([
          cell,
          name,
          outcomes(
            [...texts],
            below.map((row) => [...row]),
            true,
          ),
        ]).toEqual([
          cell,
          name,
          outcomes(
            [...texts],
            below.map((row) => [...row]),
            false,
          ),
        ]);

    // A price for each amount in the header, as in a list of discounts.
    const thousand = locale === "de" ? "1.000" : "1,000";
    const prices = {
      headers: ["Amount", "100", thousand],
      rows: [
        ["Price", decimals, decimals],
        ["Costs", "=B1 * B2", "=C1 * C2"],
      ],
    };
    expect(evaluateFormula("=C3", { ...prices, currentRow: 0, currentCol: 0 })).toEqual({ kind: "ok", value: 2500 });
    expect(evaluateFormula("=SUM(B1:C1)", { ...prices, currentRow: 0, currentCol: 0 })).toEqual({ kind: "ok", value: 1100 });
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
    // The chosen value stays what it is, so that a further calculation reads it like the cell itself.
    for (const row of kinds.keys()) expect(evaluate(`=IFS(1, B${row + 2})`)).toEqual(evaluate(`=B${row + 2}`));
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

/** What a person reads in each text, in a table that writes decimals like the prices below it. */
const TITLES: [text: string, german: number | "text" | "unreadable", english: number | "text" | "unreadable"][] = [
  ["1.000", 1000, 1],
  ["1,000", 1, 1000],
  ["1.5", 1.5, 1.5],
  ["1,5", 1.5, 1.5],
  ["10.000", 10000, 10],
  ["10,000", 10, 10000],
  ["1.234,50", 1234.5, 1234.5],
  ["1,234.50", 1234.5, 1234.5],
  ["100", 100, 100],
  ["1.000 €", 1000, 1],
  ["1,000 €", 1, 1000],
  ["€ 1.5", 1.5, 1.5],
  ["1,5 kg", 1.5, 1.5],
  ["10.000 kg", 10000, 10],
  ["10,000 kg", 10, 10000],
  ["1.000 pieces", 1000, 1],
  ["1,000 pieces", 1, 1000],
  ["from 1.000", "text", "text"],
  ["Price 2026", "text", "text"],
  ["1.000 to 2.000", "unreadable", "unreadable"],
  ["2026-10-12", "unreadable", "unreadable"],
];

describe.each([
  ["German", "2,50", 1],
  ["English", "2.50", 2],
] as const)("a number in the header of a %s table", (_, price, language) => {
  test.each(TITLES)("%s", (...title) => {
    const [text] = title;
    const reads = title[language];
    // The same text once as the title of column B and once in the first row below another header.
    for (const table of [
      { headers: ["Amount", text, "7", "Result"], rows: [["Price", price, price, ""]], top: 1 },
      {
        headers: ["A", "B", "C", "D"],
        rows: [
          ["Amount", text, "7", ""],
          ["Price", price, price, ""],
        ],
        top: 2,
      },
    ]) {
      const { top, headers, rows } = table;
      const outcome = (source: string) => {
        const result = evaluateFormula(`=${source}`, { headers, rows, currentRow: rows.length - 1, currentCol: 3 });
        return result.kind === "ok" ? result.value : result.code;
      };
      const number = (value: (read: number) => number) => (typeof reads === "number" ? value(reads) : "NON_NUMERIC");
      // A function over many cells skips text and shows a number that it cannot read.
      const many = (value: (read: number) => number) => (reads === "text" ? value(0) : number(value));
      const cell = `B${top}`;
      expect({
        top,
        product: outcome(`${cell} * 2`),
        power: outcome(`${cell} ^ 2`),
        up: outcome(`ROUNDUP(${cell})`),
        trimmed: outcome(`TRIM(${cell}) * 2`),
        passedOn: outcome(`IFS(1, ${cell}) * 2`),
        across: outcome(`SUM(A${top}:C${top})`),
        down: outcome(`SUM(B${top}:B${top + 1})`),
        same: outcome(`${cell} = ${typeof reads === "number" ? reads : `"${text}"`}`),
      }).toEqual({
        top,
        product: number((read) => read * 2),
        power: number((read) => read ** 2),
        up: number(Math.ceil),
        trimmed: number((read) => read * 2),
        passedOn: number((read) => read * 2),
        across: many((read) => read + 7),
        down: many((read) => read + 2.5),
        same: 1,
      });
    }
  });
});

/** 1.1 * 3 is 3.3000000000000003 for a computer and 3.3 for a person. Every amount here is known in whole cents. */
describe("the rest that binary calculation leaves", () => {
  const cents = (amount: number) => (amount / 100).toFixed(2);
  const calculate = (formulas: string[], source: string) =>
    evaluateFormula(source, {
      headers: ["Amount", "Result"],
      rows: formulas.map((formula) => [formula, ""]),
      currentRow: 0,
      currentCol: 1,
    });

  test("RANK gives equal amounts one place", () => {
    const amounts: { formula: string; cents: number }[] = [];
    for (let price = 1; price <= 40; price++)
      for (let count = 1; count <= 12; count++) amounts.push({ formula: `=${cents(price)} * ${count}`, cents: price * count });
    for (const base of [100, 1_000_00, 1_000_000_00])
      for (let rest = 1; rest <= 40; rest++) amounts.push({ formula: `=${cents(base + rest)} - ${cents(base)}`, cents: rest });
    for (let amount = 1; amount <= 40; amount++) amounts.push({ formula: cents(amount), cents: amount });
    const table = { headers: ["Amount", "Result"], rows: amounts.map((amount) => [amount.formula, ""]), currentRow: 0, currentCol: 1 };
    const wrong = amounts.flatMap((amount, index) => {
      const place = 1 + amounts.filter((other) => other.cents > amount.cents).length;
      const result = evaluateFormula(`=RANK(A${index + 2}, A:A)`, table);
      return result.kind === "ok" && result.value === place ? [] : [{ ...amount, place, result }];
    });
    expect(wrong).toEqual([]);
  });

  test("ROUNDUP and ROUNDDOWN round the amount that the cell shows", () => {
    const wrong: unknown[] = [];
    for (const base of [100, 1_000_00, 1_000_000_00])
      for (let rest = 1; rest <= 120; rest++)
        for (const digits of [0, 1, 2, 4, 6])
          for (const sign of [1, -1]) {
            const formula = sign === 1 ? `${cents(base + rest)} - ${cents(base)}` : `${cents(base)} - ${cents(base + rest)}`;
            const unit = Math.max(1, 10 ** (2 - digits));
            for (const [name, round] of [
              ["ROUNDUP", Math.ceil],
              ["ROUNDDOWN", Math.floor],
            ] as const) {
              const result = calculate([""], `=${name}(${formula}, ${digits})`);
              const wanted = (sign * round(rest / unit) * unit) / 100;
              if (result.kind !== "ok" || Math.abs(Number(result.value) - wanted) > 1e-12)
                wrong.push({ name, formula, digits, wanted, result });
            }
          }
    expect(wrong).toEqual([]);
  });

  test("DATEADD counts 0.29 * 100 as 29", () => {
    for (let part = 1; part <= 100; part++)
      expect([part, calculate([""], `=DATEDIFF("2026-01-01", DATEADD("2026-01-01", ${cents(part)} * 100))`)]).toEqual([
        part,
        { kind: "ok", value: part },
      ]);
  });

  test("typed numbers keep all their decimals", () => {
    const typed = ["0.0000001", "0,0000002", "0.0000003", "-0.0000001"];
    expect(typed.map((_, row) => calculate(typed, `=RANK(A${row + 2}, A:A)`))).toEqual(
      [3, 2, 1, 4].map((value) => ({ kind: "ok", value })),
    );
    expect(calculate(typed, "=ROUNDUP(A2)")).toEqual({ kind: "ok", value: 1 });
    expect(calculate(typed, "=ROUNDUP(2.0000001)")).toEqual({ kind: "ok", value: 3 });
    expect(calculate(typed, "=ROUNDUP(-2.0000001)")).toEqual({ kind: "ok", value: -3 });
    expect(calculate(typed, "=ROUNDUP(1 / 3, 6)")).toEqual({ kind: "ok", value: 0.333334 });
    // Whole numbers have no such rest, however long they are.
    const long = ["=1234567890123456 + 1", "=1234567890123456 * 1"];
    expect(calculate(long, "=RANK(A3, A:A)")).toEqual({ kind: "ok", value: 2 });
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
    expect(message("=YEAR(B2)", "en")).toBe("The date is empty");
    expect(message("=DATEADD(B2, 1)", "de")).toBe("Das Datum ist leer");
  });

  test("a number in the header that can mean two things is named without a row", () => {
    const result = evaluateFormula("=A1 * 2", { headers: ["1,000", "B"], rows: [["1", ""]], currentRow: 0, currentCol: 1 });
    expect(result).toMatchObject({ kind: "error", code: "NON_NUMERIC", unread: { text: "1,000", either: [1000, 1] } });
    expect(result.kind === "error" && [result.message, "row" in result.unread!, formatFormulaError(result, "de")]).toEqual([
      '"1,000" can mean 1000 or 1',
      false,
      expect.stringContaining("„1,000“ kann"),
    ]);
  });

  test("a message names a progress bar as its cell shows it", () => {
    expect(message("=YEAR(B3)", "de")).toBe("„1/4“ ist kein Datum wie 2026-10-12");
    expect(message("=YEAR(B3)", "en")).toBe("“1/4” is not a date such as 2026-10-12");
  });

  test("a text that only looks like a progress bar is text", () => {
    expect(formatValue("__progress:1:%__")).toBe("__progress:1:%__");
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
  test("CONCAT, COUNTIF and SUMIF keep their results", () => {
    for (const [source, value] of [
      ['=CONCAT(B2, " EUR")', "98.34000000000002 EUR"],
      ['=CONCAT(A2, " EUR") * 2', 2],
      ["=CONCAT(B3)", "__progress:0.5:1%2F2__"],
      ['=COUNTIF(A:A, "1.000")', 1],
      ['=COUNTIF(A:A, ">1.000")', 0],
      ["=SUMIF(A:A, A:A, 1000)", 1000],
      ["=LEN(B2)", 17],
    ] as const)
      expect([source, evaluateFormula(source, context)]).toEqual([source, { kind: "ok", value }]);
  });

  test("the functions and the sign that this language does not have", () => {
    for (const name of ["SUMIFS", "COUNTIFS", "LOOKUP", "JOIN"])
      expect(evaluateFormula(`=${name}(A2, A:A)`, context)).toMatchObject({ kind: "error", code: "UNKNOWN_FUNCTION" });
    expect(evaluateFormula('=A2 & " EUR"', context)).toMatchObject({
      kind: "error",
      code: "PARSE_ERROR",
      message: 'Unexpected character "&" at position 3',
    });
  });
});
