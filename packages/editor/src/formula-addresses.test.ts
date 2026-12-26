import { describe, expect, spyOn, test } from "bun:test";
import { evaluateFormula, evaluateTableCell, isTotalRow, MAX_RANGE_CELLS, MAX_RESULT_LENGTH } from "./formula";
import { MAX_FORMULA_DEPTH, MAX_FORMULA_LENGTH } from "./formula-syntax";
import { formatFormulaError } from "./markdown/pretty-table";

const headers = ["Item", "Status", "Price", "Count"];
const rows = [
  ["Lamp", "open", "10", "2"],
  ["Desk", "paid", "40", "1"],
  ["Chair", "open", "25,5", "4"],
  ["", "", "", ""],
  ["Shelf", "Open", "7", "0"],
];
const at = (source: string, currentRow = 3, currentCol = 3, table = { headers, rows }) =>
  evaluateFormula(source, { ...table, currentRow, currentCol });
const value = (source: string, currentRow?: number, currentCol?: number, table?: { headers: string[]; rows: string[][] }) => {
  const result = at(source, currentRow, currentCol, table);
  return result.kind === "ok" ? result.value : result.code;
};

describe("addresses", () => {
  test("cells, ranges, letters and whole columns work beside titles", () => {
    expect(value("=C2 * D2")).toBe(20);
    expect(value("=c2")).toBe(10);
    expect(value("=$C$3 + C$2 + $C2")).toBe(60);
    expect(value("=SUM(C2:C4)")).toBe(75.5);
    expect(value("=SUM(C4:C2)")).toBe(75.5);
    expect(value("=SUM(C2:D3)")).toBe(53);
    expect(value("=SUM(C)")).toBe(82.5);
    expect(value("=SUM(C:C)")).toBe(82.5);
    expect(value("=SUM(C:D)")).toBe(89.5);
    expect(value("=SUM(Price)")).toBe(82.5);
    expect(value("=C * D", 0)).toBe(20);
    expect(value("=A1")).toBe("Item");
    expect(value("=B3")).toBe("paid");
  });

  test("a title wins over a letter and over an address", () => {
    const table = { headers: ["B", "x", "A2"], rows: [["1", "20", "300"]] };
    expect(value("=B", 0, 2, table)).toBe(1);
    expect(value("=SUM(B)", 0, 2, table)).toBe(1);
    expect(value("=SUM(B:B)", 0, 2, table)).toBe(20);
    expect(value("=A2", 0, 1, table)).toBe(300);
    expect(value("=$A$2", 0, 1, table)).toBe(1);
  });

  test("a cell never counts itself in a column, and a range with it names one without", () => {
    const table = { headers: ["v"], rows: [["1"], ["2"], ["=SUM(A)"], ["=SUM(A:A)"], ["=SUM(A2:A6)"], ["=SUM(A2:A3)"]] };
    expect(value("=SUM(A2:A3)", 5, 0, table)).toBe(3);
    const own = at("=SUM(A2:A6)", 4, 0, table);
    expect(own).toMatchObject({ kind: "error", code: "OWN_CELL", suggestion: "A2:A5" });
    if (own.kind === "error") {
      expect(formatFormulaError(own, "en")).toBe("“A2:A6” contains the cell of this formula\n→ Suggestion: A2:A5");
      expect(formatFormulaError(own, "de")).toBe("„A2:A6“ enthält die Zelle dieser Formel\n→ Vorschlag: A2:A5");
    }
    const single = { headers: ["v"], rows: [["1"], ["2"], ["=SUM(A)"]] };
    expect(value("=SUM(A)", 2, 0, single)).toBe(3);
    const broken = {
      headers: ["v", "w"],
      rows: [
        ["1", ""],
        ["=SUM(A2:A4)", ""],
        ["", "=SUM(A:A)"],
      ],
    };
    expect(value("=SUM(A:A)", 2, 1, broken)).toBe("OWN_CELL");
    expect(value("=SUM(A:A)", 2, 0, { headers: ["v"], rows: [["1"], ["2"], ["=SUM(A:A)"]] })).toBe(3);
  });

  test("a circle of addresses is an error, not a sum without some cells", () => {
    const table = {
      headers: ["v", "w"],
      rows: [
        ["=SUM(B2:B3)", "=A2"],
        ["5", "6"],
      ],
    };
    expect(value("=SUM(B2:B3)", 0, 0, table)).toBe("CIRCULAR_REF");
    expect(value("=A2", 0, 1, table)).toBe("CIRCULAR_REF");
  });

  test("errors say which address is wrong", () => {
    expect(value("=C9")).toBe("OUT_OF_TABLE");
    expect(value("=SUM(C2:C9)")).toBe("OUT_OF_TABLE");
    expect(value("=SUM(C2:Z3)")).toBe("OUT_OF_TABLE");
    expect(value("=Z9")).toBe("UNKNOWN_COLUMN");
    expect(value("=#REF! + 1")).toBe("REF_GONE");
    expect(value("=SUM(#REF!)")).toBe("REF_GONE");
    expect(value("=C2:C3")).toBe("NEEDS_FUNCTION");
    expect(at("=C2:C3")).toMatchObject({ suggestion: "SUM(C2:C3)" });
    expect(value("=SUM(C2:C)")).toBe("PARSE_ERROR");
    expect(value("=SUM(`C2`:C3)")).toBe("PARSE_ERROR");
    expect(value("=SUMIF(C2:C4, B2:B3, 1)")).toBe("SIZE_MISMATCH");
  });

  test("other column functions take addresses too", () => {
    expect(value('=COUNTIF(B2:B4, "open")')).toBe(2);
    expect(value('=SUMIF(C2:C4, B2:B4, "open")')).toBe(35.5);
    expect(value("=IFEMPTY(C5, 9)")).toBe(9);
    expect(value("=IFEMPTY(C2, 9)")).toBe(10);
    expect(value("=MAX(C2:D4)")).toBe(40);
  });

  test("a sum over its own row is no summary row", () => {
    expect(isTotalRow(["Total", "=SUM(C2:C6)"])).toBe(true);
    expect(isTotalRow(["Lamp", "=SUM(C2:D2)"])).toBe(false);
  });
});

describe("spelling", () => {
  test("=, <>, & and ^ work as in other spreadsheets, and the old spellings stay", () => {
    expect(value("=C2 = 10")).toBe(1);
    expect(value("=C2 <> 10")).toBe(0);
    expect(value('=IF(B2="open"; "yes"; "no")')).toBe("yes");
    expect(value('=A2 & " " & B2 & 1 + 2')).toBe("Lamp open3");
    expect(value("=2 ^ 10")).toBe(1024);
    expect(value("=2 * 3 ^ 2")).toBe(18);
    expect(value("=(-8) ^ 0.5")).toBe("NON_NUMERIC");
    expect(value('="a" & "b" = "ab"')).toBe(1);
  });

  test("a comma starts decimals outside a function and separates inside", () => {
    expect(value("=0,05 * 100")).toBe(5);
    expect(value("=(1,5 + 1) * 2")).toBe(5);
    expect(value("=ROUND(2,5)")).toBe(2);
    expect(value("=ROUND((2,5), 0)")).toBe("PARSE_ERROR");
    expect(value("=ROUND(2.345; 1)")).toBe(2.3);
    expect(value("=SUM(C) * 0,5")).toBe(41.25);
    expect(value("=1, 2")).toBe("PARSE_ERROR");
  });
});

describe("new functions", () => {
  test("PRODUCT, RANK, ROUNDUP and ROUNDDOWN", () => {
    expect(value("=PRODUCT(C2:C3)")).toBe(400);
    expect(value("=PRODUCT(C5:C5)")).toBe(0);
    expect(value("=RANK(C2, C)")).toBe(3);
    expect(value("=RANK(Price, Price)", 1, 3)).toBe(1);
    expect(value("=ROUNDUP(2.31, 1)")).toBe(2.4);
    expect(value("=ROUNDDOWN(2.39, 1)")).toBe(2.3);
    expect(value("=ROUNDUP(-2.1)")).toBe(-3);
    expect(value("=ROUNDDOWN(-2.9)")).toBe(-2);
    expect(value("=ROUNDUP(1.1, 2)")).toBe(1.1);
    expect(value("=ROUNDUP(0.0001)")).toBe(1);
    expect(value("=ROUNDUP(1234, -2)")).toBe(1300);
    expect(value("=ROUNDDOWN(1234, -2)")).toBe(1200);
  });

  test("a condition is read once, however many cells it meets", () => {
    const reads = (source: string, count: number) => {
      const table = { headers: ["Item", "Price"], rows: Array.from({ length: count }, (_, row) => [`Item ${row}`, String(row)]) };
      const exec = spyOn(RegExp.prototype, "exec");
      try {
        const result = value(source, 0, 0, table);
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
    ] as const)
      for (const source of [
        `=COUNTIFS(Price, ${condition})`,
        `=IF(SUMIFS(Price, Price, ${condition}) >= 0, COUNTIFS(Price, ${condition}), 0)`,
      ]) {
        const long = reads(source, 1000);
        expect(long).toEqual({ result: found, reads: reads(source, 10).reads });
      }
    expect(reads('=COUNTIFS(Price, ">7.25")', 1000).reads).toBeGreaterThan(0);
  });

  test("SUMIFS and COUNTIFS combine conditions", () => {
    expect(value('=COUNTIFS(Status, "open", Price, ">9")')).toBe(2);
    expect(value('=SUMIFS(Price, Status, "open", Count, "<4")')).toBe(10);
    expect(value('=SUMIFS(C2:C6, B2:B6, "<>open")')).toBe(47);
    expect(value('=COUNTIFS(Price, ">=10", Price, "<=40")')).toBe(3);
    expect(value('=COUNTIFS(Status, "")')).toBe(1);
    expect(value('=COUNTIFS(Status, "<>")')).toBe(4);
    expect(value("=COUNTIFS(Price, 40)")).toBe(1);
    expect(value('=COUNTIFS(Price, "<=" & C2)')).toBe(2);
    expect(value("=COUNTIFS(Price)")).toBe("WRONG_ARG_COUNT");
    expect(value("=SUMIFS(Price, Status)")).toBe("WRONG_ARG_COUNT");
    expect(value('=SUMIFS(C2:C3, Status, "open")')).toBe("SIZE_MISMATCH");
  });

  test("LOOKUP, JOIN and IFS", () => {
    expect(value('=LOOKUP("Chair", Item, Price)')).toBe("25,5");
    expect(value('=LOOKUP("Chair", A, C) * 2')).toBe(51);
    expect(value("=LOOKUP(40, C2:C4, A2:A4)")).toBe("Desk");
    expect(value('=LOOKUP("Sofa", Item, Price)')).toBe("NOT_FOUND");
    expect(value('=IFERROR(LOOKUP("Sofa", Item, Price), 0)')).toBe(0);
    expect(value("=JOIN(Item)")).toBe("Lamp, Desk, Chair, Shelf");
    expect(value('=JOIN(A2:B3, "-")')).toBe("Lamp-open-Desk-paid");
    expect(value('=IFS(C2 > 90, "A", C2 > 5, "B", "C")')).toBe("B");
    expect(value('=IFS(C2 > 90, "A", "C")')).toBe("C");
    expect(value('=IFS(C2 > 90, "A")')).toBe("");
  });

  test("DATEADD keeps the calendar", () => {
    const add = (date: string, count: number, unit: string) => value(`=DATEADD("${date}", ${count}, "${unit}")`);
    expect(add("2026-10-12", 1, "days")).toBe("2026-10-13");
    expect(value('=DATEADD("2026-12-31", 1)')).toBe("2027-01-01");
    expect(add("2026-10-12", -2, "weeks")).toBe("2026-09-28");
    expect(add("2026-01-31", 1, "months")).toBe("2026-02-28");
    expect(add("2028-01-31", 1, "m")).toBe("2028-02-29");
    expect(add("2026-03-31", -1, "months")).toBe("2026-02-28");
    expect(add("2026-05-31", 1, "month")).toBe("2026-06-30");
    expect(add("2026-11-30", 14, "months")).toBe("2028-01-30");
    expect(add("2028-02-29", 1, "years")).toBe("2029-02-28");
    expect(add("2028-02-29", 4, "y")).toBe("2032-02-29");
    expect(add("2026-03-28 23:30", 1, "d")).toBe("2026-03-29 23:30");
    expect(add("9999-12-31", 1, "d")).toBe("NOT_A_DATE");
    expect(add("2026-10-12", 1e12, "years")).toBe("NOT_A_DATE");
    expect(add("2026-02-30", 1, "d")).toBe("NOT_A_DATE");
    expect(add("2026-10-12", 1, "hours")).toBe("PARSE_ERROR");
  });

  test("YEAR, MONTH, DAY and WEEKDAY read the date as it is written", () => {
    expect(value('=YEAR("2026-10-12")')).toBe(2026);
    expect(value('=MONTH("2026-10-12")')).toBe(10);
    expect(value('=DAY("2026-10-01T00:30:00Z")')).toBe(1);
    expect(value('=DAY("2026-10-01 23:59")')).toBe(1);
    expect(value('=WEEKDAY("2026-10-12")')).toBe(1);
    expect(value('=WEEKDAY("2026-10-11")')).toBe(7);
    const wrong = at('=YEAR("12.10.2026")');
    expect(wrong).toMatchObject({ code: "NOT_A_DATE" });
    if (wrong.kind === "error") expect(formatFormulaError(wrong, "de")).toBe("„12.10.2026“ ist kein Datum wie 2026-10-12");
  });

  test("WEEK follows ISO 8601 on every day of 60 years", () => {
    // Independent count: week 1 is the one with January 4; weeks go on from Monday to Monday.
    const day = 86_400_000;
    let year = 1989;
    const weekOne = (year: number) => {
      const fourth = Date.UTC(year, 0, 4);
      return fourth - ((new Date(fourth).getUTCDay() + 6) % 7) * day;
    };
    for (let time = Date.UTC(1990, 0, 1); time < Date.UTC(2050, 0, 1); time += day) {
      while (time >= weekOne(year + 1)) year++;
      const date = new Date(time).toISOString().slice(0, 10);
      const actual = value(`=WEEK("${date}")`);
      if (actual !== Math.floor((time - weekOne(year)) / (7 * day)) + 1) throw new Error(`${date}: ${actual}`);
    }
    expect(value('=WEEK("2027-01-01")')).toBe(53);
    expect(value('=WEEK("2024-12-30")')).toBe(1);
  });

  test("dates are the same in every time zone, also where a day has no midnight", () => {
    const previous = process.env.TZ;
    try {
      for (const [zone, offset] of [
        ["UTC", 0],
        ["Pacific/Kiritimati", -840],
        ["Pacific/Pago_Pago", 660],
        ["America/Santiago", 240],
      ] as const) {
        process.env.TZ = zone;
        expect({ zone, offset: new Date("2026-08-01T12:00:00Z").getTimezoneOffset() }).toEqual({ zone, offset });
        const parts = ["YEAR", "MONTH", "DAY", "WEEKDAY", "WEEK"].map((name) => value(`=${name}("2026-09-06")`));
        expect({ zone, parts }).toEqual({ zone, parts: [2026, 9, 6, 7, 36] });
        expect(value('=DATEADD("2026-09-05", 1)')).toBe("2026-09-06");
        expect(value('=DATEADD("2026-01-31T23:30:00Z", 1, "months")')).toBe("2026-02-28T23:30:00Z");
      }
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});

describe("limits", () => {
  const started = () => performance.now();

  test("length and depth", () => {
    expect(value(`=${"1+".repeat(MAX_FORMULA_LENGTH / 2)}1`)).toBe("TOO_LONG");
    expect(value(`=${"1+".repeat(4000)}1`)).toBe(4001);
    expect(value(`=${"(".repeat(MAX_FORMULA_DEPTH + 1)}1${")".repeat(MAX_FORMULA_DEPTH + 1)}`)).toBe("TOO_DEEP");
    expect(value(`=${"(".repeat(MAX_FORMULA_DEPTH)}1${")".repeat(MAX_FORMULA_DEPTH)}`)).toBe(1);
    expect(value(`=${"-".repeat(4000)}1`)).toBe("TOO_DEEP");
    expect(value(`=${"ABS(".repeat(2000)}`)).toBe("TOO_DEEP");
  });

  test("a range has a largest size, and a column has none", () => {
    const long = { headers: ["a", "b"], rows: Array.from({ length: MAX_RANGE_CELLS + 1 }, () => ["1", ""]) };
    expect(value(`=SUM(A2:A${MAX_RANGE_CELLS + 2})`, 0, 1, long)).toBe("RANGE_TOO_LARGE");
    expect(value("=SUM(A)", 0, 1, long)).toBe(MAX_RANGE_CELLS + 1);
    expect(value("=MAX(A)", 0, 1, long)).toBe(1);
  });

  test("a text cannot grow without end", () => {
    // Each row doubles the text of the row above.
    const doubling = { headers: ["t"], rows: [["ab"], ...Array.from({ length: 60 }, (_, row) => [`=A${row + 2} & A${row + 2}`])] };
    expect(evaluateTableCell(13, 0, { ...doubling, currentRow: 0, currentCol: 0 })).toMatchObject({ kind: "ok" });
    expect(value(doubling.rows[60]![0]!, 60, 0, doubling)).toBe("RESULT_TOO_LONG");
    const text = "x".repeat(4000);
    expect(value(`=REPLACE("${text}", "x", "${text}")`)).toBe("RESULT_TOO_LONG");
    expect(value(`=LEN(REPLACE("${"x".repeat(100)}", "x", "${"y".repeat(300)}"))`)).toBe(30_000);
    expect(MAX_RESULT_LENGTH).toBe(32_767);
  });

  test("a long chain is calculated from both ends", () => {
    const count = 5000;
    const chain = { headers: ["n"], rows: Array.from({ length: count }, (_, row) => [row ? `=A${row + 1} + 1` : "1"]) };
    expect(value(chain.rows.at(-1)![0]!, count - 1, 0, chain)).toBe(count);
    const upwards = { headers: ["n"], rows: Array.from({ length: count }, (_, row) => [row < count - 1 ? `=A${row + 3} + 1` : "1"]) };
    expect(value(upwards.rows[0]![0]!, 0, 0, upwards)).toBe(count);
    // Reading the cell above twice must not double the work with every row.
    const pairs = { headers: ["n"], rows: Array.from({ length: 200 }, (_, row) => [row ? `=(A${row + 1} + A${row + 1}) / 2` : "1"]) };
    expect(evaluateTableCell(199, 0, { ...pairs, currentRow: 199, currentCol: 0 })).toEqual({ kind: "ok", value: 1 });
  });

  test("circles end quickly with an error", () => {
    const size = 60;
    const everyone = { headers: ["n"], rows: Array.from({ length: size }, (_, row) => [`=SUM(n) + ${row}`]) };
    const start = started();
    expect(evaluateTableCell(0, 0, { ...everyone, currentRow: 0, currentCol: 0 }).kind).toBe("error");
    const ring = { headers: ["n"], rows: Array.from({ length: 2000 }, (_, row) => [`=A${row === 1999 ? 2 : row + 3}`]) };
    expect(evaluateTableCell(0, 0, { ...ring, currentRow: 0, currentCol: 0 }).kind).toBe("error");
    // A generous bound: without a limit nobody would live to see the end.
    expect(started() - start).toBeLessThan(20_000);
  }, 30_000);

  test("a table whose formulas read too much says so instead of making people wait", () => {
    const count = 5000;
    const rows = Array.from({ length: count }, (_, row) => ["1", `=SUM(A2:A${count + 1}) + ${row}`]);
    const table = { headers: ["a", "b"], rows };
    const start = started();
    const results = rows.map((_, row) => evaluateTableCell(row, 1, { ...table, currentRow: row, currentCol: 1 }));
    expect(results[0]).toEqual({ kind: "ok", value: count });
    expect(results.at(-1)).toMatchObject({ code: "TOO_COMPLEX" });
    expect(started() - start).toBeLessThan(20_000);
  }, 30_000);

  test("a limit in one cell also shows in the sum over it", () => {
    const table = { headers: ["a"], rows: [["1"], [`=${"-".repeat(100)}1`], ["=1 / 0"]] };
    expect(value("=SUM(a)", 0, 1, table)).toBe("TOO_DEEP");
    const failing = { headers: ["a"], rows: [["1"], ["=1 / 0"]] };
    expect(value("=SUM(a)", 0, 1, failing)).toBe(1);
  });
});
