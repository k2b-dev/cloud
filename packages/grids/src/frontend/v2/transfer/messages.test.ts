import { describe, expect, test } from "bun:test";
import { transferMessages } from "./messages";

// The sentence of the check "readable" from the counts the transfers API reports: tables and records read, one of
// each in the singular, none said as none, and an older result without the tables as the mockup words it.

const count = (value: number, text = String(value)) => ({ count: value, text });

describe("Grids v2 › the words of an import's counts", () => {
  test("German says the tables and records read, in the singular for one, and none as none", () => {
    const { t } = transferMessages.resolve(["de"]);
    expect(t.readable({ tables: count(12), records: count(3400, "3.400") })).toBe("3.400 Datensätze in 12 Tabellen sind lesbar.");
    expect(t.readable({ tables: count(1), records: count(1) })).toBe("Der Datensatz in 1 Tabelle ist lesbar.");
    expect(t.readable({ tables: count(2), records: count(0) })).toBe("Die Datei hat keine Datensätze in 2 Tabellen.");
    expect(t.readable({ tables: count(0), records: count(0) })).toBe("Die Datei hat keine Tabellen.");
    // a result older than the tables' count leaves them out rather than say zero
    expect(t.readable({ records: count(1580, "1.580") })).toBe("Alle 1.580 Datensätze und Verweise sind lesbar.");
  });

  test("English says the same", () => {
    const { t } = transferMessages.resolve(["en"]);
    expect(t.readable({ tables: count(12), records: count(3400, "3,400") })).toBe("3,400 records in 12 tables can be read.");
    expect(t.readable({ tables: count(1), records: count(1) })).toBe("The record in 1 table can be read.");
    expect(t.readable({ tables: count(2), records: count(0) })).toBe("The file has no records in 2 tables.");
    expect(t.readable({ tables: count(0), records: count(0) })).toBe("The file has no tables.");
    expect(t.readable({ records: count(1580, "1,580") })).toBe("All 1,580 records and references can be read.");
  });
});
