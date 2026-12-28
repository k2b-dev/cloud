/**
 * SUMIFS, COUNTIFS, LOOKUP, JOIN, RANK and `&`. The expected values are written out: what each cell shows, and the
 * number that a person reads in it. Random tables on every page follow in `formula-rule.test.ts` of Notebooks.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { evaluateFormula, evaluateTableCell, formatValue, MAX_RESULT_LENGTH, textOfHtml } from "./formula";
import { LIGATURES } from "./markdown/lib/ligatures";
import { evaluatePrettyTable, formatFormulaError } from "./markdown/pretty-table";

type Table = { headers: string[]; rows: string[][] };
/** What the page shows for a formula that stands in a free column of the table. */
const shows = (table: Table, source: string, locale?: string): string | number => {
  const rows = table.rows.map((row, index) => [...row, index === 0 ? source : ""]);
  const result = evaluatePrettyTable({ headers: [...table.headers, "Result"], rows }, { locale })[0]!.cells.at(-1)!.result;
  return result.kind === "ok" ? (typeof result.value === "number" ? result.value : formatValue(result.value, locale)) : result.code;
};
const column = (...cells: string[]): Table => ({ headers: ["Amount"], rows: cells.map((cell) => [cell]) });

const items: Table = {
  headers: ["Item", "Status", "Price", "Count"],
  rows: [
    ["Lamp", "open", "10", "2"],
    ["Desk", "paid", "40", "1"],
    ["Chair", "open", "25,5", "4"],
    ["", "", "", ""],
    ["Shelf", "Open", "7", "0"],
  ],
};

describe("functions", () => {
  test("SUMIFS and COUNTIFS combine conditions", () => {
    for (const [source, value] of [
      ['=COUNTIFS(Status, "open", Price, ">9")', 2],
      ['=SUMIFS(Price, Status, "open", Count, "<4")', 10],
      ['=SUMIFS(C2:C6; B2:B6; "<>open")', 47],
      ['=COUNTIFS(Price, ">=10", Price, "<=40")', 3],
      ["=COUNTIFS(Price, 40)", 1],
      ['=COUNTIFS(Price, "<=" & C2)', 2],
      ['=COUNTIFS(Price, "< " & C2)', 1],
      ['=COUNTIFS(Price, "<" & "=" & C2)', 2],
      ['=COUNTIFS(Price, "<" & "=10")', 2],
      ["=COUNTIFS(Price)", "WRONG_ARG_COUNT"],
      ["=SUMIFS(Price, Status)", "WRONG_ARG_COUNT"],
      ['=SUMIFS(C2:C3, Status, "open")', "SIZE_MISMATCH"],
      ['=COUNTIFS(Price, ">")', "EMPTY_LIMIT"],
      ['=COUNTIFS(Price, ">" & C5)', "EMPTY_LIMIT"],
      ['=COUNTIFS(Price, ">Oak")', "NON_NUMERIC"],
    ] as const)
      expect([source, shows(items, source)]).toEqual([source, value]);
  });

  test("an empty cell is not equal to a value and equal to nothing, as in a plain comparison", () => {
    for (const [source, value] of [
      ['=COUNTIFS(Status, "")', 1],
      ['=COUNTIFS(Status, "=")', 1],
      ['=COUNTIFS(Status, "<>")', 4],
      ['=COUNTIFS(Status, "<>open")', 3],
      ['=COUNTIFS(Status, "<>" & B2)', 3],
      ["=B5 <> B2", 1],
      ['=COUNTIFS(Status, "=" & B5)', 1],
      ["=B5 = B5", 1],
    ] as const)
      expect([source, shows(items, source)]).toEqual([source, value]);
  });

  test("LOOKUP finds the first cell and gives back the one beside it", () => {
    for (const [source, value] of [
      ['=LOOKUP("Chair", Item, Price)', "25,5"],
      ['=LOOKUP("Chair", A, C) * 2', 51],
      ["=LOOKUP(40, C2:C4, A2:A4)", "Desk"],
      ['=LOOKUP("Sofa", Item, Price)', "NOT_FOUND"],
      ['=IFERROR(LOOKUP("Sofa", Item, Price), 0)', 0],
      ["=LOOKUP(A5, Item, Price)", "EMPTY_SEARCH"],
      ['=LOOKUP("Lamp", Item, C2:C3)', "SIZE_MISMATCH"],
      ['=LOOKUP("Lamp", Item)', "WRONG_ARG_COUNT"],
    ] as const)
      expect([source, shows(items, source)]).toEqual([source, value]);
  });

  test("JOIN skips empty cells", () => {
    expect(shows(items, "=JOIN(Item)")).toBe("Lamp, Desk, Chair, Shelf");
    expect(shows(items, '=JOIN(A2:B3, "-")')).toBe("Lamp-open-Desk-paid");
    expect(shows(items, "=JOIN(A5:B5)")).toBe("");
    expect(shows(items, "=JOIN()")).toBe("WRONG_ARG_COUNT");
  });

  test("& is weaker than + and stronger than a comparison", () => {
    expect(shows(items, '=A2 & " " & B2 & 1 + 2')).toBe("Lamp open3");
    expect(shows(items, '="a" & "b" = "ab"')).toBe(1);
  });
});

describe("a condition reads a number as it is written", () => {
  test("a limit from a cell counts as in the comparison of the two cells", () => {
    const german = column("1.500", "250", "1.234,50", "12,50", "1.000");
    expect(shows(german, '=COUNTIFS(A2:A5, ">" & A6)')).toBe(2);
    expect(shows(german, '=SUMIFS(A2:A5, A2:A5, ">" & A6)')).toBe(2734.5);
    expect(shows(german, '=COUNTIFS(A2:A5, ">1.000")')).toBe(2);
    expect(shows(german, '=COUNTIFS(A2:A5, CONCAT(">", A6))')).toBe(2);
    expect(shows(german, '=LOOKUP("1.500", A:A, A:A)')).toBe("1.500");
  });

  test.each([
    ['=CONCAT(2.5 * 4.95, " kg")', "de"],
    ["=TRIM(2.5 * 4.95)", "de"],
    ['=REPLACE("12.375 box", "box", "kg")', "de"],
    ['=2.5 * 4.95 & " kg"', "de"],
    ['=2.5 * 4.95 & " kg"', "en"],
    ['=JOIN(A7:A7) & " kg"', "de"],
  ])("a text that another function wrote is 12.375 kg in a German column too: %s", (limit, locale) => {
    const table: Table = {
      headers: ["Weight", "Limit"],
      rows: [
        ["1.000", limit],
        ["20,5", '=">" & B2'],
        ["11,5", ""],
        ["14,5", ""],
        ["12,375", ""],
        ["=2.5 * 4.95", ""],
      ],
    };
    const plain = ["2", "3", "4", "5", "6"].map((row) => shows(table, `=A${row} > B2`, locale));
    expect(plain).toEqual([1, 1, 0, 1, 0]);
    expect(shows(table, '=COUNTIFS(A2:A6, ">" & B2)', locale)).toBe(3);
    expect(shows(table, "=COUNTIFS(A2:A6, B3)", locale)).toBe(3);
    expect(shows(table, '=SUMIFS(A2:A6, A2:A6, ">" & B2)', locale)).toBe(1035);
    expect(shows(table, '=COUNTIFS(A2:A6, "<=" & B2)', locale)).toBe(2);
    // `==` compares the numbers only when one of the texts is nothing but a number.
    expect(shows(table, "=LOOKUP(B2, A2:A6, A2:A6)", locale)).toBe("12,375");
  });

  test("a date is a limit too, and a number has no place before it", () => {
    const dates = column("2026-10-12", "2026-10-12T09:30:00Z", "2026", "2026-11-01", "Oak");
    expect(shows(dates, '=COUNTIFS(A:A, ">2026-10-12")')).toBeGreaterThan(0);
    expect(shows(dates, '=COUNTIFS(A2:A5, "<=" & A2)')).toBe(1);
    expect(shows(dates, '=COUNTIFS(A2:A5, ">=" & A5)')).toBe(1);
  });

  test("a number that can mean two things is an error, not a guess", () => {
    const both = column("1.234", "2.5", "2,5");
    expect(shows(both, '=COUNTIFS(A2:A3, ">" & A2)')).toBe("NON_NUMERIC");
    expect(shows(both, '=COUNTIFS(A3:A4, ">1.000")')).toBe("NON_NUMERIC");
    expect(shows(both, '=(A2 & " kg") * 1')).toBe("NON_NUMERIC");
    // One text with numbers of two languages.
    const german = column("1.000", "2,5");
    expect(shows(german, '=(A2 & " (" & 0.5 & ")") * 1', "en")).toBe("NON_NUMERIC");
    expect(shows(german, '=(A2 & " (" & 0.5 & ")") * 1', "de")).toBe(1000);
  });

  test("a function that takes a text apart keeps how its numbers are written", () => {
    const german = column("1.000", "2,5");
    for (const source of [
      'UPPER(A2 & " kg")',
      'LOWER(A2 & " KG")',
      'LEFT(A2 & " kg", 5)',
      'RIGHT("Nr " & A2, 5)',
      'SUBSTRING("Nr " & A2 & " kg", 3, 5)',
      'REPLACE(A2 & " kg", "kg", "t")',
      'REPLACE(A2 & " kg", ",", ".")',
      'TRIM(A2 & " ")',
      'CONCAT(A2 & " kg", " net")',
    ])
      expect([source, shows(german, `=${source} * 1`), shows(german, `=COUNTIFS(A2:A3, "=" & ${source} * 1)`)]).toEqual([source, 1000, 1]);
    // A new point is a decimal point, as in every text that a formula builds.
    expect(shows(column("12,375"), '=REPLACE(A2 & " kg", ",", ".") * 1')).toBe(12.375);
    expect(shows(column("12,375", "2,5"), '=COUNTIFS(A2:A3, REPLACE("12,375", ",", "."))')).toBe(1);
  });

  test("a sign counts in both spellings, also when it stands in a cell", () => {
    const prices = (sign: string, limit = "10"): Table => ({
      headers: ["Price", "Sign", "Limit"],
      rows: [
        ["5", sign, limit],
        ["10", "", ""],
        ["15", "", ""],
      ],
    });
    for (const [spellings, count, sum] of [
      [["="], 1, 10],
      [["=="], 1, 10],
      [["<>", "!=", "≠", "**!=**"], 2, 20],
      [["<"], 1, 5],
      [["<=", "≤", "`<=`"], 2, 15],
      [[">"], 1, 15],
      [[">=", "≥", "**>=**"], 2, 25],
    ] as const)
      for (const sign of spellings) {
        // A cell that starts with `=` is a formula.
        const table = prices(sign.startsWith("=") ? `="${sign}"` : sign);
        for (const condition of [
          "B2 & C2",
          '"" & B2 & C2',
          'JOIN(B2:C2, "")',
          "LOOKUP(5, A2:A4, B2:B4) & C2",
          "IF(1, B2, 0) & C2",
          '(B2 & "") & C2',
          '" " & B2 & " " & C2',
          ...(/[*`]/.test(sign) ? [] : ["CONCAT(B2, C2)", `"${sign}" & C2`, `"${sign}10"`, `" ${sign} 10"`]),
        ]) {
          const found = [shows(table, `=COUNTIFS(A2:A4, ${condition})`), shows(table, `=SUMIFS(A2:A4, A2:A4, ${condition})`)];
          expect([sign, condition, ...found]).toEqual([sign, condition, count, sum]);
        }
        if (sign.startsWith("=")) continue;
        const whole = prices(/[*`]/.test(sign) ? sign.replace(/=/, "=10") : `${sign}10`);
        for (const condition of ['B2 & ""', 'JOIN(B2:B2, "") & ""', 'UPPER(B2 & "")', 'LOOKUP(5, A2:A4, B2:B4) & ""'])
          expect([sign, condition, shows(whole, `=COUNTIFS(A2:A4, ${condition})`)]).toEqual([sign, condition, count]);
      }

    const states = column("paid", "open", "paid");
    for (const [condition, count] of [
      ['"!=paid"', 1],
      ['"==paid"', 2],
      ['"!=" & A2', 1],
      ['"==" & A2', 2],
      ['"!" & "=" & A2', 1],
      ['"!" & "=paid"', 1],
      ['"=" & "=paid"', 2],
      ['"!="', 3],
      ['"=="', 0],
    ] as const)
      expect([condition, shows(states, `=COUNTIFS(A2:A4, ${condition})`)]).toEqual([condition, count]);
  });

  test("a sign that the page draws as a symbol counts as it was typed", () => {
    const signs = LIGATURES.map(({ source }) => source).filter((source) => /^[<>!]/.test(source));
    expect(signs).toEqual(["<=>", "<->", "<-", "<=", ">=", "!="]);
    for (const sign of signs)
      for (const limit of ["5", "5.5", "€5"]) {
        const table: Table = {
          headers: ["Price", "Sign", "Limit", "Condition"],
          rows: [["-10", sign, limit, `${sign}${limit}`], ["-5"], ["5"], ["10"]].map((row) => [...row, "", "", ""].slice(0, 4)),
        };
        const typed = shows(table, "=COUNTIFS(A2:A5, D2)");
        for (const condition of ['D2 & ""', '"" & D2', "JOIN(D2:D2)", "B2 & C2", 'JOIN(B2:C2, "")', "CONCAT(B2, C2)"])
          expect([sign, limit, condition, shows(table, `=COUNTIFS(A2:A5, ${condition})`)]).toEqual([sign, limit, condition, typed]);
      }
  });

  test("a sign that does not exist is an error, and a text with a sign stays a text after one", () => {
    const table = column("paid", ">5", "≤ 3 kg", "← back");
    for (const [condition, result] of [
      ['"=>5"', "UNKNOWN_SIGN"],
      ['"=<5"', "UNKNOWN_SIGN"],
      ['"===paid"', "UNKNOWN_SIGN"],
      ['"!==paid"', "UNKNOWN_SIGN"],
      ['"=" & ">5"', "UNKNOWN_SIGN"],
      ['"=>" & A2', "UNKNOWN_SIGN"],
      ['"=" & A3', 1],
      ['"!=" & A3', 3],
      ['"=" & A4', 1],
      ['"← back"', 1],
      ['"!paid"', 0],
    ] as const)
      expect([condition, shows(table, `=COUNTIFS(A2:A5, ${condition})`)]).toEqual([condition, result]);
  });

  test("a condition is read once, however many cells it meets", () => {
    const reads = (source: string, count: number) => {
      const table = { headers: ["Item", "Price"], rows: Array.from({ length: count }, (_, row) => [`Item ${row}`, String(row)]) };
      const exec = spyOn(RegExp.prototype, "exec");
      try {
        const result = evaluateFormula(source, { ...table, currentRow: 0, currentCol: 0 });
        return { result, reads: exec.mock.calls.filter(([text]) => String(text).includes("7.25")).length };
      } finally {
        exec.mockRestore();
      }
    };
    for (const [condition, found] of [
      ['">7.25"', 992],
      ['"<=7.25"', 8],
      ['"=7.25"', 0],
      ['"<>7.25"', 1000],
      ["7.25", 0],
    ] as const) {
      const source = `=COUNTIFS(Price, ${condition})`;
      expect(reads(source, 1000)).toEqual({ result: { kind: "ok", value: found }, reads: reads(source, 10).reads });
    }
    expect(reads('=COUNTIFS(Price, ">7.25")', 1000).reads).toBeGreaterThan(0);
  });
});

describe("& and JOIN write what the cell shows", () => {
  test("a typed number as it is typed, and a calculated one in the language of the page", () => {
    const prices: Table = {
      headers: ["Price", "Copy"],
      rows: [
        ["10.50", "=A2"],
        ["19.90", '=IF(1, A3, "")'],
        ["=89.4 * 1.1", "=LOOKUP(A2, A:A, A:A)"],
      ],
    };
    expect(shows(prices, '=A2 & " EUR"', "de")).toBe("10.50 EUR");
    expect(shows(prices, '=B2 & " EUR"', "de")).toBe("10,5 EUR");
    expect(shows(prices, '=B2 & " EUR"', "en")).toBe("10.5 EUR");
    expect(shows(prices, "=JOIN(B:B)", "de")).toBe("10,5, 19,9, 10,5");
    expect(shows(prices, '=A4 & " EUR"', "de")).toBe("98,34 EUR");
    expect(shows(prices, '=CONCAT(A4, " EUR")', "de")).toBe("98.34000000000002 EUR");
  });

  test("words instead of Markdown", () => {
    const marked = column(
      "**Oak**",
      "[Ash](https://example.org/ash)",
      "2026-10-12T09:30:00Z",
      "`Elm`",
      "Fir -> Pine",
      "Tom & Ada",
      "a < b",
    );
    expect(shows(marked, '=JOIN(A2:A3) & "!"', "de")).toBe("Oak, Ash!");
    expect(shows(marked, '=A4 & ""', "de")).toMatch(/^12\. Okt\. 2026, \d\d:30$/);
    expect(shows(marked, "=JOIN(A5:A8)", "en")).toBe("Elm, Fir → Pine, Tom & Ada, a < b");
    // `=A2` shows the source, so `&` writes that for it.
    const copy: Table = { headers: ["Name", "Copy"], rows: [["**Oak**", "=A2"]] };
    expect(shows(copy, '=B2 & "!"')).toBe("**Oak**!");
    // The search itself compares what stands in the cells.
    expect(shows(marked, '=COUNTIFS(A:A, "=" & A2)')).toBe(1);
  });

  test("a progress bar is its label", () => {
    const done = column("=PROGRESS(0.5, 2)", "=PROGRESS(0.5)");
    expect(shows(done, "=JOIN(A:A)", "de")).toBe("0,5/2, 50%");
    expect(shows(done, "=JOIN(A:A)", "en")).toBe("0.5/2, 50%");
  });

  test("one table shown in two languages writes its texts in each of them", () => {
    const context = { headers: ["A", "B"], rows: [["=89.4 * 1.1", '=A2 & " EUR"']], currentRow: 0, currentCol: 1 };
    const inLanguage = (locale?: string) => evaluateTableCell(0, 1, { ...context, locale });
    for (const [locale, value] of [
      ["de", "98,34 EUR"],
      ["en", "98.34 EUR"],
      [undefined, "98.34 EUR"],
      ["de", "98,34 EUR"],
    ] as const)
      expect(inLanguage(locale)).toEqual({ kind: "ok", value });
  });

  test("the text a person reads in HTML", () => {
    expect(
      textOfHtml('<a href="/x?a=1&amp;b=2" title="a > b"><i class="ti" aria-hidden="true"></i>Oak &amp;amp; Ash</a><!-- note -->'),
    ).toBe("Oak &amp; Ash");
    expect(textOfHtml('Oak<br>Ash <img src="x.png" alt="Tree"> <span aria-hidden="true">hidden <b>too</b></span>&#8364;&unknown;')).toBe(
      "Oak Ash Tree €&unknown;",
    );
  });

  test("a long text is read once, however many parts it has", () => {
    const readBy = (source: string, rows: string[][]) => {
      let characters = 0;
      const exec = RegExp.prototype.exec;
      const count = spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, text: string) {
        // The reader of the formula itself passes the whole formula for each of its words, and reads one word of it.
        if (!this.sticky) characters += text.length;
        return exec.call(this, text);
      });
      try {
        expect(evaluateFormula(source, { headers: ["Item", "Result"], rows, currentRow: 0, currentCol: 1 }).kind).toBe("ok");
      } finally {
        count.mockRestore();
      }
      return characters;
    };
    const cells = (count: number) => Array.from({ length: count }, (_, row) => [`Item ${1000 + row}`, ""]);
    const names = (count: number) => cells(count).map((_, row) => `A${row + 2}`);
    for (const formula of [
      (count: number) => `=JOIN(A2:A${count + 1})`,
      (count: number) => `=${names(count).join(" & ")}`,
      (count: number) => `=CONCAT(${names(count).join(", ")})`,
    ]) {
      const [once, twice] = [100, 200].map((count) => readBy(formula(count), cells(count))) as [number, number];
      expect(once).toBeGreaterThan(0);
      expect(twice).toBeLessThan(once * 2.5);
    }
  });

  test("a text cannot grow without end", () => {
    // Each row doubles the text of the row above.
    const rows = [["ab"], ...Array.from({ length: 60 }, (_, row) => [`=A${row + 2} & A${row + 2}`])];
    const context = { headers: ["t"], rows, currentRow: 0, currentCol: 0 };
    expect(evaluateTableCell(13, 0, context)).toMatchObject({ kind: "ok" });
    expect(evaluateTableCell(60, 0, context)).toMatchObject({ kind: "error", code: "RESULT_TOO_LONG" });
    const long = column(...Array.from({ length: 40 }, () => "x".repeat(1000)));
    expect(shows(long, "=JOIN(A:A)")).toBe("RESULT_TOO_LONG");
    expect(shows(long, '=LEN(JOIN(A2:A31, ""))')).toBe(30_000);
    expect(MAX_RESULT_LENGTH).toBe(32_767);
  });
});

/** 1.1 * 3 is 3.3000000000000003 for a computer and 3.3 for a person. Every amount here is known as a whole number. */
describe("RANK", () => {
  /** The places that RANK gives, beside those of the exact amounts. */
  const places = (amounts: { formula: string; exact: bigint }[]) => {
    const context = {
      headers: ["Amount", "Place"],
      rows: amounts.map(({ formula }, row) => [formula, `=RANK(A${row + 2}, A:A)`]),
      currentRow: 0,
      currentCol: 0,
    };
    return amounts.flatMap(({ formula, exact }, row) => {
      const place = 1 + amounts.filter((other) => other.exact > exact).length;
      const result = evaluateTableCell(row, 1, context);
      return result.kind === "ok" && result.value === place ? [] : [{ formula, place, result }];
    });
  };
  const decimal = (whole: number, decimals: number) => (whole / 10 ** decimals).toFixed(decimals);

  test("the largest number is first, and equal numbers share a place", () => {
    const prices: Table = {
      headers: ["Price", "Count", "Total"],
      rows: [
        ["1,10", "3", "=A2 * B2"],
        ["3,30", "1", "=A3 * B3"],
        ["1,00", "2", "=A4 * B4"],
      ],
    };
    expect(["C2", "C3", "C4"].map((cell) => shows(prices, `=RANK(${cell}, C:C)`))).toEqual([1, 1, 3]);
    expect(shows(items, "=RANK(C2, C)")).toBe(3);
    expect(shows(items, "=RANK(A2, C)")).toBe("NON_NUMERIC");
    expect(shows(items, "=RANK(C2)")).toBe("WRONG_ARG_COUNT");
  });

  test("equal amounts have one place, and different ones never", () => {
    const amounts: { formula: string; exact: bigint }[] = [];
    const cents = (value: number) => BigInt(value) * 10n ** 6n;
    for (let price = 1; price <= 40; price++)
      for (let count = 1; count <= 12; count++) amounts.push({ formula: `=${decimal(price, 2)} * ${count}`, exact: cents(price * count) });
    for (const base of [100, 1_000_00, 1_000_000_00])
      for (let rest = 1; rest <= 40; rest++)
        amounts.push({ formula: `=${decimal(base + rest, 2)} - ${decimal(base, 2)}`, exact: cents(rest) });
    for (let amount = 1; amount <= 40; amount++) amounts.push({ formula: decimal(amount, 2), exact: cents(amount) });
    expect(places(amounts)).toEqual([]);
  });

  test("random prices and quantities with up to four decimals each", () => {
    let state = 6946;
    const below = (count: number) => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((state / 2_147_483_648) * count);
    };
    for (let table = 0; table < 40; table++) {
      // Few digits meet often, many digits lie close together.
      const size = [12, 60, 1_000, 40_000, 9_999_999][table % 5]!;
      const amounts = Array.from({ length: 80 }, () => {
        const [price, quantity] = [1 + below(size), 1 + below(size > 40_000 ? 40_000 : size)];
        const [priceDecimals, quantityDecimals] = [below(5), below(5)];
        const exact = BigInt(price) * BigInt(quantity) * 10n ** BigInt(8 - priceDecimals - quantityDecimals);
        return { formula: `=${decimal(price, priceDecimals)} * ${decimal(quantity, quantityDecimals)}`, exact };
      });
      expect({ table, wrong: places(amounts) }).toEqual({ table, wrong: [] });
    }
  });

  test("typed numbers keep all their decimals", () => {
    const typed = column("0.0000001", "0,0000002", "0.0000003", "-0.0000001");
    expect([2, 3, 4, 5].map((row) => shows(typed, `=RANK(A${row}, A:A)`))).toEqual([3, 2, 1, 4]);
    // Whole numbers have no such rest, however long they are.
    expect(shows(column("=1234567890123456 + 1", "=1234567890123456 * 1"), "=RANK(A3, A:A)")).toBe(2);
  });
});

test("messages name the value and the sign in both languages", () => {
  const table = {
    headers: ["A", "B"],
    rows: [
      ["5", ""],
      ["Oak", "=PROGRESS(1, 4)"],
    ],
    currentRow: 0,
    currentCol: 2,
  };
  const message = (source: string, locale: string) => {
    const result = evaluateFormula(source, { ...table, locale });
    return result.kind === "error" ? formatFormulaError(result, locale) : result.value;
  };
  for (const [source, english, german] of [
    ["=LOOKUP(B2, A:A, B:B)", "The value to search for is empty", "Der gesuchte Wert ist leer"],
    ['=COUNTIFS(A:A, ">" & B2)', "The value after “>” is empty", "Der Wert hinter „>“ ist leer"],
    ['=SUMIFS(A:A, A:A, "<=" & B2)', "The value after “<=” is empty", "Der Wert hinter „<=“ ist leer"],
    ["=LOOKUP(B3, A:A, B:B)", "“1/4” was not found", "„1/4“ wurde nicht gefunden"],
  ] as const)
    expect([source, message(source, "en"), message(source, "de")]).toEqual([source, english, german]);
});
