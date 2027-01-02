import { describe, expect, test } from "bun:test";
import { isFactKind, readValue, showValue, typedValue, VALUE_KINDS, type Value, type ValueKind } from "./values";

const de = { locale: "de", today: "2027-01-02" };
const en = { locale: "en", today: "2027-01-02" };
/** The space before a unit does not break. */
const plain = (text: string) => text.replace(/\s/g, " ");

describe("values of each kind", () => {
  test.each<[ValueKind, string, Value | null, Value | null]>([
    // kind, text, German, English
    ["number", "1.234,50", 1234.5, 1234.5],
    ["number", "1,234.50", 1234.5, 1234.5],
    ["number", "1.234", 1234, 1.234],
    ["number", "1,234", 1.234, 1234],
    ["number", "-5", -5, -5],
    ["number", "−5", -5, -5],
    ["number", "12 kg", null, null],
    ["number", "12 %", null, null],
    ["number", "ten", null, null],
    ["euro", "1.234,50 €", 1234.5, 1234.5],
    ["euro", "€1,234.50", 1234.5, 1234.5],
    ["euro", "EUR 20", 20, 20],
    ["euro", "5,- €", 5, 5],
    ["euro", "20", 20, 20],
    ["euro", "20 $", null, null],
    ["percent", "12 %", 12, 12],
    ["percent", "12,5%", 12.5, 12.5],
    ["percent", "12", 12, 12],
    ["percent", "12 €", null, null],
    ["date", "15.1.2027", "2027-01-15", "2027-01-15"],
    ["date", "15.01.27", "2027-01-15", "2027-01-15"],
    ["date", "15.1.", "2027-01-15", "2027-01-15"],
    ["date", "2027-01-15", "2027-01-15", "2027-01-15"],
    ["date", "3/4/2027", "2027-04-03", "2027-03-04"],
    ["date", "2027-02-30", null, null],
    ["date", "30.2.2027", null, null],
    ["date", "morgen", "2027-01-03", "2027-01-03"],
    ["date", "+14", "2027-01-16", "2027-01-16"],
    ["date", "soon", null, null],
    ["checkbox", "ja", true, true],
    ["checkbox", "[ ]", false, false],
    ["checkbox", "maybe", null, null],
    ["text", "1.234,50", "1.234,50", "1.234,50"],
  ])("%s reads %p", (kind, source, german, english) => {
    expect(readValue(kind, source, de)).toEqual(german);
    expect(readValue(kind, source, en)).toEqual(english);
  });

  test("a stored number means the same in every language, and a stored text is no day without one", () => {
    expect(readValue("number", 1.234, de)).toBe(1.234);
    expect(readValue("euro", 12, de)).toBe(12);
    expect(readValue("date", 12, de)).toBeNull();
    expect(readValue("checkbox", 1, de)).toBeNull();
    expect(readValue("number", true, de)).toBeNull();
    expect(readValue("date", "morgen", { locale: "de" })).toBeNull();
    expect(readValue("date", "15.1.", { locale: "de" })).toBeNull();
  });

  test("shows values as the language writes them", () => {
    const shown = (kind: ValueKind, value: Value) => [de, en].map((context) => plain(showValue(kind, value, context)));
    expect(shown("number", 1234.5)).toEqual(["1.234,5", "1,234.5"]);
    expect(shown("euro", 1234.5)).toEqual(["1.234,50 €", "€1,234.50"]);
    expect(shown("percent", 12)).toEqual(["12 %", "12%"]);
    expect(shown("date", "2027-01-15")).toEqual(["15. Jan. 2027", "Jan 15, 2027"]);
    expect(shown("checkbox", true)).toEqual(["Ja", "Yes"]);
    expect(shown("text", "open")).toEqual(["open", "open"]);
  });

  test("what is shown and what is typed again read back as the same value", () => {
    const values: [ValueKind, Value][] = [
      ["number", 1234.5],
      ["number", 1.234],
      ["number", -1234],
      ["number", 0.07],
      ["euro", 1234.5],
      ["percent", 7.5],
      ["date", "2027-03-04"],
      ["date", "1985-12-31"],
      ["checkbox", false],
      ["text", "a: b"],
      ["person", "user:11111111-1111-4111-8111-111111111111"],
      ["tags", "#garden, #harvest"],
      ["link", "note://abc123, https://example.com/plan"],
    ];
    expect([...new Set(values.map(([kind]) => kind))].sort()).toEqual(VALUE_KINDS.filter((kind) => !isFactKind(kind)).sort());
    for (const context of [de, en])
      for (const [kind, value] of values) {
        expect(readValue(kind, typedValue(kind, value, context), context)).toBe(value);
        if (kind !== "date") expect(readValue(kind, showValue(kind, value, context), context)).toBe(value);
      }
  });
});
