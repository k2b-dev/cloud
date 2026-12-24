import { describe, expect, test } from "bun:test";
import { decimalMarkFor, isRowLabel, readNumber } from "./table-number";

/** The number a text holds, or why there is none. */
const value = (text: string) => {
  const reading = readNumber(text);
  if (reading.kind === "either") return [reading.point, reading.comma];
  return reading.kind === "number" ? reading.value : reading.kind;
};

describe("readNumber", () => {
  test.each([
    // As formulas write numbers: read as before.
    ["42", 42],
    ["12.50", 12.5],
    ["5.", 5],
    [".5", 0.5],
    ["-3.25", -3.25],
    ["1.5e3", 1500],
    ["0.125", 0.125],
    ["1234.567", 1234.567],
    ["12.3456", 12.3456],
    // Decimal comma.
    ["89,40", 89.4],
    ["0,125", 0.125],
    ["1234,567", 1234.567],
    ["1.234,56", 1234.56],
    ["1.234.567", 1234567],
    ["1.234.567,8", 1234567.8],
    // Decimal point with thousands.
    ["1,234.56", 1234.56],
    ["1,234,567", 1234567],
    // Thousands split by a space or an apostrophe.
    ["1 234,56", 1234.56],
    ["1\u00a0234,56", 1234.56],
    ["1\u202f234\u202f567,89", 1234567.89],
    ["1&nbsp;234,56 €", 1234.56],
    ["1 234", 1234],
    ["1'234.50", 1234.5],
    ["1’234’567.50", 1234567.5],
    ["1 234,567", 1234.567],
    // Signs, also the ones a spreadsheet or a text correction puts in.
    ["+5,5", 5.5],
    ["\u22125,50", -5.5],
    ["\u20135,50 €", -5.5],
    ["- 5,00 €", -5],
    ["-$5.25", -5.25],
    ["€ -5,25", -5.25],
    // Currency, percent and unit do not change the number.
    ["5 €", 5],
    ["1.234,56\u00a0€", 1234.56],
    ["$1,234.56", 1234.56],
    ["US$ 12.50", 12.5],
    ["EUR 12,50", 12.5],
    ["CHF 1'234.50", 1234.5],
    ["5,- €", 5],
    ["12.–", 12],
    ["19 %", 19],
    ["7,5%", 7.5],
    ["12,5 kg", 12.5],
    ["80,5 m2", 80.5],
    ["3.5 t CO2", 3.5],
    ["3 apples", 3],
    ["12,50 € (inkl. 19 % MwSt.)", 12.5],
    ["5.50 €/100 g", 5.5],
  ])("reads %j as %p", (text, expected) => {
    expect(value(text)).toBe(expected);
  });

  test.each(["1.234", "1,234"])("%s has two values", (text) => {
    expect(value(text)).toEqual(text.includes(".") ? [1.234, 1234] : [1234, 1.234]);
    expect(value(`-${text} €`)).toEqual(text.includes(".") ? [-1.234, -1234] : [-1234, -1.234]);
  });

  test.each([
    "1,2,3",
    "1.2.3",
    "1.23,4,5",
    "1,23.4",
    "12.34.567",
    "1,2345,678",
    "1 23",
    "0170 1234567",
    "1.234 567",
    "10-20",
    "10 – 20",
    "3/4",
    "1½",
    "12:30",
    "2 h 30",
    "1 h 30 min",
    "3 x 5",
    "5,00-",
    "5,00- €",
    "-$-5",
    "2026-10-12",
    "12.10.2026",
    "2. Halbjahr",
    "1,5e6",
  ])("%j starts with a number and is not one", (text) => {
    expect(value(text)).toBe("unreadable");
  });

  test.each(["", " ", "n/a", "-", "–", "€", "ca. 500", "TOP 10", "Q3", "**5**", "(500)", "%"])("%j is text", (text) => {
    expect(value(text)).toBe("text");
  });

  test("a long run of digits or separators does not backtrack", () => {
    expect(value(`${"0".repeat(50_000)}x`)).toBe(0);
    expect(value(`1${",".repeat(50_000)}1`)).toBe("unreadable");
    expect(value(`1${" ".repeat(50_000)}x`)).toBe(1);
    expect(value(`1${"(".repeat(50_000)}`)).toBe(1);
  });
});

test("the column shows how 1.234 is meant, or else the rest of the table", () => {
  expect(decimalMarkFor([["1.234"], ["89,40"]], 0)).toBe("comma");
  expect(decimalMarkFor([["1,234"], ["$1,234.50"]], 0)).toBe("point");
  expect(decimalMarkFor([["1.234", "89,40"]], 0)).toBe("comma");
  // The own column comes first.
  expect(
    decimalMarkFor(
      [
        ["1.125", "12,50"],
        ["0.5", "8,90"],
      ],
      0,
    ),
  ).toBe("point");
  expect(decimalMarkFor([["1.234"], ["89,40"], ["89.40"]], 0)).toBe("both");
  expect(decimalMarkFor([["1.234", "89,40", "89.40"]], 0)).toBe("both");
  expect(decimalMarkFor([["1.234"], ["2.500"], ["800"], ["=ROUND(a, 2) * 1.19"]], 0)).toBeUndefined();
});

test("dates and ordinals name a row", () => {
  for (const text of ["2026-10-12", "2026-10-12 09:30", "12.10.2026", "12.10.", "10/12/26", "2. Halbjahr", "12. Oktober 2026"])
    expect(isRowLabel(text), text).toBe(true);
  for (const text of ["12.10", "1.234.567", "3 apples", "10-20", "3/4", "2026", "n/a"]) expect(isRowLabel(text), text).toBe(false);
});
