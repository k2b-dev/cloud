import { describe, expect, test } from "bun:test";
import { type Field, scaleOf } from "../../engine/model";
import { parseNumberInput, scaledText } from "./number-input";
import { numberText, unitsOf } from "./record-values";

// Cell input normalisation (bauplan "Exact numbers", rule d): what a person types becomes the scaled integer Grids
// stores, exactly at the field's places, or a refusal with its reason; never a silent rounding.

const value = (text: string, locale: string, scale: number) => {
  const parsed = parseNumberInput(text, locale, scale);
  return parsed?.ok ? parsed.value : parsed?.reason;
};

describe("parseNumberInput", () => {
  test("reads the locale's decimal separator and groups of three", () => {
    expect(value("2,5", "de", 3)).toBe(2500);
    expect(value("1.234,56", "de", 2)).toBe(123_456);
    expect(value("1,234.56", "en", 2)).toBe(123_456);
    expect(value("1.234", "de", 0)).toBe(1234);
    expect(value("-0,01", "de", 2)).toBe(-1);
  });

  test("removes group spaces, bidi marks, units and currency signs; maps minus signs and other digits", () => {
    expect(value("1 234,5", "de", 1)).toBe(12_345);
    expect(value("1 234,5", "fr", 1)).toBe(12_345);
    expect(value("‎12,50 €", "de", 2)).toBe(1250);
    expect(value("19 %", "de", 2)).toBe(1900);
    expect(value("−12", "de", 0)).toBe(-12);
    expect(value("١٢٫٥", "en", 1)).toBe("form");
    expect(value("١٢", "en", 0)).toBe(12);
    expect(value("۱۲.۵", "en", 1)).toBe(125);
    expect(value("1'234.5", "de-CH", 1)).toBe(12_345);
  });

  test("refuses what is no number in the reader's locale, more places than the field has, and too much", () => {
    expect(value("1,5", "en", 1)).toBe("form");
    expect(value("1.23,4", "de", 1)).toBe("form");
    expect(value("zehn", "de", 0)).toBe("form");
    expect(value("2,5005", "de", 3)).toBe("places");
    expect(value("0,5", "de", 0)).toBe("places");
    expect(value("9".repeat(17), "de", 0)).toBe("range");
    expect(value("1".repeat(41), "de", 0)).toBe("long");
    expect(parseNumberInput("  ", "de", 2)).toBeUndefined();
  });

  test("writes a scaled integer back as its digits", () => {
    expect(scaledText(2500, 3)).toBe("2.500");
    expect(scaledText(-1, 2)).toBe("-0.01");
    expect(scaledText(12, 0)).toBe("12");
  });

  test("every value reads back as the page writes it, with its unit or currency", () => {
    const fields: Field[] = [
      { name: "gewicht", type: "decimal", scale: 3, unit: "kg" },
      { name: "satz", type: "decimal", scale: 2, unit: "%" },
      { name: "preis", type: "money", currency: "CHF" },
      { name: "betrag", type: "money", currency: "EUR", scale: 4 },
      { name: "usd", type: "money", currency: "USD" },
      { name: "menge", type: "integer" },
    ];
    for (const locale of ["de", "de-CH", "en", "fr"])
      for (const field of fields)
        for (const value of [0, 1, -1250, 123_456_789, 7_000_000_000]) {
          const shown = numberText(field, value, locale);
          const read = parseNumberInput(shown, locale, scaleOf(field), unitsOf(field, locale));
          expect([locale, field.name, shown, read]).toEqual([locale, field.name, shown, { ok: true, value }]);
        }
  });
});
