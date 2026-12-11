import { expect, test } from "bun:test";
import { formatMoneyInput, parseMoneyInput } from "./money-text";

test("money text follows locale digits and grouping without losing minor units", () => {
  for (const locale of ["en-US", "de-DE", "fr-FR", "ar-EG", "hi-IN", "de-AT", "fr-CH", "fa-IR"])
    for (const value of ["1234.56", "-0.01", "90071992547409.91"]) {
      const formatted = formatMoneyInput(value, "EUR", locale);
      if (formatted === undefined) throw new Error(`Could not format ${value} for ${locale}`);
      expect(parseMoneyInput(formatted, "EUR", locale)).toBe(value);
    }
  expect(formatMoneyInput("1234.56", "EUR", "de-DE")).toBe("1.234,56");
  expect(parseMoneyInput("1.234", "KWD", "en-US")).toBe("1.234");
  expect(parseMoneyInput("1234", "JPY", "en-US")).toBe("1234");
});

test("invalid canonical amounts cannot be formatted as editable localized text", () => {
  for (const value of ["12.345", "1.234,56", "90071992547409.92"]) expect(formatMoneyInput(value, "EUR", "de-DE")).toBeUndefined();
});

test("refused money text is never shortened, rounded or silently submitted", () => {
  for (const text of ["1,23", "12.345", "1e3", "123 dollars", "90071992547409.92"])
    expect(parseMoneyInput(text, "EUR", "en-US")).toBeUndefined();
  expect(parseMoneyInput("1.1", "JPY", "en-US")).toBeUndefined();
  expect(parseMoneyInput("", "EUR", "de-DE")).toBe("");
});
