import { describe, expect, test } from "bun:test";
import { choiceStatus, compactDate, compactNumber } from "./record-cell-format";

// A v2 table shows values at a glance when their field sets no format: amounts grouped in a currency's sign, days with
// their weekday and the year only when it is another, a choice's colour as its state.
const NOW = new Date("2026-11-27T12:00:00.000Z");

describe("a table cell's amount", () => {
  // the sign stands after a space that keeps it with its amount
  test("is grouped, with the field's places, a currency code as its sign", () => {
    expect(compactNumber("12400.00", { unit: "EUR", decimalPlaces: 2 }, "de")).toBe("12.400,00\u00a0€");
    expect(compactNumber(96.4, { unit: "EUR", decimalPlaces: 2 }, "de")).toBe("96,40\u00a0€");
    expect(compactNumber("12400", { unit: "EUR", decimalPlaces: 2 }, "en")).toBe("€12,400.00");
    expect(compactNumber({ amount: "2180.5" }, { unit: "EUR", decimalPlaces: 2 }, "de")).toBe("2.180,50\u00a0€");
  });

  test("keeps another unit as words beside the number, and a number without one plain", () => {
    expect(compactNumber("1250", { unit: "kg" }, "de")).toBe("1.250 kg");
    expect(compactNumber("3", { unit: "Stk.", unitPosition: "prefix" }, "de")).toBe("Stk. 3");
    expect(compactNumber(1234567, {}, "de")).toBe("1.234.567");
    expect(compactNumber("7.25", { integerOnly: true }, "de")).toBe("7");
  });

  test("is no number for text, so the cell shows what is stored", () => {
    expect(compactNumber("abc", {}, "de")).toBeNull();
    expect(compactNumber("", {}, "de")).toBeNull();
    expect(compactNumber(null, {}, "de")).toBeNull();
    // more digits than a number holds exactly: the stored text, not a rounded amount
    expect(compactNumber("98765432109876543.21", { unit: "EUR" }, "de")).toBeNull();
  });
});

describe("a table cell's day", () => {
  test("has its weekday and the year only when it is not this year", () => {
    expect(compactDate("2026-11-30", {}, "de", NOW)).toBe("Mo., 30.11.");
    expect(compactDate("2025-11-14", {}, "de", NOW)).toBe("Fr., 14.11.2025");
    expect(compactDate("2026-11-30", {}, "en", NOW)).toBe("Mon, 11/30");
  });

  test("keeps its time in the person's zone when the field has one", () => {
    expect(compactDate("2026-11-30T08:15:00.000Z", { includeTime: true, timeZone: "Europe/Berlin" }, "de", NOW)).toBe("Mo., 30.11., 09:15");
  });

  test("is no day for anything else", () => {
    expect(compactDate("morgen", {}, "de", NOW)).toBeNull();
    expect(compactDate(20261130, {}, "de", NOW)).toBeNull();
  });
});

describe("a choice's colour", () => {
  test("says its state: red a problem, orange and yellow waiting, green done", () => {
    expect(choiceStatus("#ff0000")).toBe("bad");
    expect(choiceStatus("#dc2626")).toBe("bad");
    expect(choiceStatus("#ffa500")).toBe("warn");
    expect(choiceStatus("#ffff00")).toBe("warn");
    expect(choiceStatus("#008000")).toBe("ok");
  });

  test("is quiet for blue, purple, grey and no colour", () => {
    expect(choiceStatus("#0000ff")).toBeUndefined();
    expect(choiceStatus("#800080")).toBeUndefined();
    expect(choiceStatus("#808080")).toBeUndefined();
    expect(choiceStatus(undefined)).toBeUndefined();
    expect(choiceStatus("not a colour")).toBeUndefined();
  });
});
