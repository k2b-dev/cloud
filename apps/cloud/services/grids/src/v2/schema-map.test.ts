import { describe, expect, test } from "bun:test";
import { GridsBase } from "../engine/base";
import { anna, frozenClock } from "../engine/engine.test-fixture";
import { MemoryHost } from "../engine/memory-store";
import type { BaseSchema } from "../engine/model";
import { parseSchema } from "../engine/schema";
import { applySchema, previewSchema } from "../engine/schema-change";
import { TABLE_CONFIGS } from "../frontend/v2/_fixtures/werkstatt";
import type { Field as UiField } from "../frontend/v2/model";
import { fieldsOfTable, identifierOf, withTableFields } from "./schema-map";

/** The Werkstatt base before its invoices get fields: customers, and payments that point to invoices. */
const start: BaseSchema = {
  version: 1,
  tables: [
    { name: "kunden", label: "Kunden", fields: [{ name: "name", label: "Name", type: "text", required: true }], rules: {} },
    { name: "rechnungen", label: "Rechnungen", record: "Rechnung", fields: [], rules: {} },
    {
      name: "zahlungen",
      label: "Zahlungen",
      fields: [
        { name: "rechnung", label: "Rechnung", type: "reference", table: "rechnungen", required: true },
        { name: "betrag", label: "Betrag", type: "money", currency: "EUR" },
      ],
      rules: {},
    },
  ],
};
const invoice = TABLE_CONFIGS.rechnungen!.fields;
/** Ids are the screen's business; the mapping keeps everything else. */
const withoutIds = (fields: UiField[]) =>
  JSON.parse(JSON.stringify(fields, (key, value) => (key === "id" ? undefined : value))) as unknown[];
const mapped = (schema: BaseSchema, table: string, fields: UiField[]) => {
  const result = withTableFields(schema, table, fields);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return parseSchema(result.schema);
};

describe("v2 schema mapping", () => {
  test("the invoice fields of the mockups become a schema the engine accepts and read back the same", async () => {
    const schema = mapped(start, "rechnungen", invoice);
    const t = schema.tables.find((x) => x.name === "rechnungen")!;
    expect(t.fields.map((f) => f.name)).toEqual([
      "nr",
      "kunde",
      "datum",
      "leistungsdatum",
      "bestellnummer",
      "zustaendig",
      "positionen",
      "netto",
      "ust",
      "brutto",
      "bezahlt",
      "offen",
      "pdf",
      "e_rechnung",
    ]);
    expect(t.fields.find((f) => f.name === "kunde")).toMatchObject({ type: "reference", table: "kunden" });
    expect(t.fields.find((f) => f.name === "nr")).toMatchObject({ type: "sequence", prefix: "RE-2026-", width: 5 });
    expect(t.fields.find((f) => f.name === "netto")).toMatchObject({
      type: "sum",
      list: "positionen",
      of: "netto",
      currency: "EUR",
      scale: 2,
    });
    expect(t.fields.find((f) => f.name === "bezahlt")).toMatchObject({ type: "refsum", table: "zahlungen", ref: "rechnung", of: "betrag" });
    expect(t.fields.find((f) => f.name === "offen")).toMatchObject({
      type: "money",
      currency: "EUR",
      scale: 2,
      formula: { op: "sub", args: [{ ref: "brutto" }, { ref: "bezahlt" }] },
    });
    expect(withoutIds(fieldsOfTable(schema, "rechnungen"))).toEqual(withoutIds(invoice));
    // The engine builds the tables, triggers and sums from it.
    const base = await GridsBase.create(new MemoryHost(), "map", { version: 1, tables: [] }, frozenClock());
    await applySchema(base, anna, { ...schema, version: 1 }, { expectVersion: 1, backupName: "pre" });
    expect(base.schema.tables.map((x) => x.name)).toEqual(["kunden", "rechnungen", "zahlungen"]);
  });

  test("a new label keeps the identifier, and formulas follow the label", () => {
    const schema = mapped(start, "rechnungen", invoice);
    const shown = fieldsOfTable(schema, "rechnungen").map((f): UiField => {
      if (f.id === "brutto") return { ...f, name: "Gesamt" };
      if (f.type === "formula") return { ...f, expression: "Gesamt − Bezahlt" };
      return f;
    });
    const renamed = mapped(schema, "rechnungen", shown);
    const t = renamed.tables.find((x) => x.name === "rechnungen")!;
    expect(t.fields.find((f) => f.name === "brutto")!.label).toBe("Gesamt");
    expect(t.fields.find((f) => f.name === "offen")).toMatchObject({ formula: { args: [{ ref: "brutto" }, { ref: "bezahlt" }] } });
    expect(fieldsOfTable(renamed, "rechnungen").find((f) => f.id === "offen")).toMatchObject({ expression: "Gesamt − Bezahlt" });
  });

  test("a renamed list, column or number keeps the sums and formulas that still name it as it was", () => {
    const schema = mapped(start, "rechnungen", invoice);
    const renamed = mapped(
      schema,
      "rechnungen",
      fieldsOfTable(schema, "rechnungen").map((f): UiField => {
        if (f.id === "brutto") return { ...f, name: "Gesamt" };
        if (f.type !== "list") return f;
        const names: Record<string, string> = { menge: "Anzahl", netto: "Betrag" };
        return { ...f, name: "Posten", columns: f.columns.map((c) => ({ ...c, name: names[c.id] ?? c.name })) };
      }),
    );
    const [before, after] = [schema, renamed].map((s) => s.tables.find((x) => x.name === "rechnungen")!.fields);
    const plain = (fields: typeof before) => JSON.parse(JSON.stringify(fields, (key, value) => (key === "label" ? undefined : value)));
    // only the names changed: what each sum and formula reads is the same
    expect(plain(after)).toEqual(plain(before));
    const shown = fieldsOfTable(renamed, "rechnungen");
    expect(shown.find((f) => f.id === "netto")).toMatchObject({ from: "Posten", of: "Betrag" });
    expect(shown.find((f) => f.id === "offen")).toMatchObject({ expression: "Gesamt − Bezahlt" });
    expect(shown.find((f) => f.id === "positionen")).toMatchObject({
      columns: expect.arrayContaining([expect.objectContaining({ id: "netto", expression: "Anzahl × Einzelpreis" })]),
    });
  });

  test("a new field or column with the name of one deleted in the same change starts empty; the old values go", async () => {
    const base = await GridsBase.create(
      new MemoryHost(),
      "map",
      {
        version: 1,
        tables: [
          {
            name: "kunden",
            label: "Kunden",
            fields: [
              { name: "rabatt", label: "Rabatt", type: "text" },
              { name: "orte", label: "Orte", type: "list", maxItems: 10, fields: [{ name: "ort", label: "Ort", type: "text" }] },
            ],
            rules: {},
          },
        ],
      },
      frozenClock(),
    );
    const id = await base.insert(anna, "kunden", { rabatt: "zehn", orte: [{ ort: "Halle" }] });
    const next = mapped(base.schema, "kunden", [
      { id: "orte", name: "Orte", type: "list", maxItems: 10, columns: [{ id: "neue-spalte", name: "Ort", type: "text" }] },
      { id: "neues-feld", name: "Rabatt", type: "text" },
    ]);
    // the dialog says that the values go, so the base takes them away, and makes its backup first
    const preview = await previewSchema(base, next);
    expect(preview.destructive).toBe(true);
    await applySchema(base, anna, { ...next, version: 1 }, { expectVersion: 1, backupName: "pre" });
    const row = await base.get("kunden", id);
    expect(JSON.stringify(row)).not.toContain("zehn");
    expect(JSON.stringify(row)).not.toContain("Halle");
    expect(fieldsOfTable(base.schema, "kunden").map((field) => field.name)).toEqual(["Orte", "Rabatt"]);
  });

  test("settings the screens do not show stay while a field keeps its type", () => {
    const schema: BaseSchema = {
      version: 1,
      tables: [{ name: "kunden", label: "Kunden", fields: [{ name: "mail", label: "E-Mail", type: "text", unique: true }], rules: {} }],
    };
    const kept = mapped(schema, "kunden", [{ id: "mail", name: "E-Mail", type: "text", maxLength: 320 }]);
    expect(kept.tables[0]!.fields[0]).toEqual({ name: "mail", label: "E-Mail", type: "text", unique: true, maxLength: 320 });
  });

  test("a choice keeps the colours of the options it offers; a removed or renamed option loses its colour", () => {
    const schema: BaseSchema = { version: 1, tables: [{ name: "kunden", label: "Kunden", fields: [], rules: {} }] };
    const choice: UiField = {
      id: "zahlungsart",
      name: "Zahlungsart",
      type: "select",
      options: ["Überweisung", "Karte", "Bar"],
      colors: { Karte: "blue", Bar: "emerald" },
    };
    const coloured = mapped(schema, "kunden", [choice]);
    expect(coloured.tables[0]!.fields[0]).toMatchObject({ type: "select", colors: { Karte: "blue", Bar: "emerald" } });
    expect(withoutIds(fieldsOfTable(coloured, "kunden"))).toEqual(withoutIds([choice]));
    const fewer = mapped(coloured, "kunden", [{ ...choice, options: ["Überweisung", "EC-Karte"] }]);
    expect(fewer.tables[0]!.fields[0]).not.toHaveProperty("colors");
    expect(fieldsOfTable(fewer, "kunden")[0]).not.toHaveProperty("colors");
  });

  test("what cannot be translated is named per field", () => {
    const issues = (fields: UiField[]) => {
      const result = withTableFields(start, "rechnungen", fields);
      return result.ok ? [] : result.issues.map((x) => `${x.field}:${x.code}`);
    };
    expect(issues([{ id: "a", name: "A", type: "reference", table: "Lager" }])).toEqual(["a:table"]);
    expect(
      issues([
        { id: "a", name: "A", type: "formula", expression: "Rabatt × 2", result: { type: "decimal", scale: 2 }, rounding: "half-up" },
      ]),
    ).toEqual(["a:name"]);
    expect(
      issues([{ id: "a", name: "A", type: "formula", expression: "×", result: { type: "decimal", scale: 2 }, rounding: "half-up" }]),
    ).toEqual(["a:expression"]);
    expect(issues([{ id: "a", name: "A", type: "sequence", format: "RE-#-2026" }])).toEqual(["a:format"]);
    expect(issues([{ id: "a", name: "A", type: "sum", from: "Kunden", of: "Name" }])).toEqual(["a:sum"]);
    expect(issues([{ id: "a", name: "A", type: "sum", from: "Lager", of: "Menge" }])).toEqual(["a:sum"]);
    expect(issues([{ id: "a", name: "A", type: "select", options: [] }])).toEqual(["a:options"]);
    expect(
      issues([{ id: "a", name: "A", type: "list", maxItems: 5, columns: [{ id: "b", name: "B", type: "select", options: [] }] }]),
    ).toEqual(["a:options"]);
  });

  test("identifiers are plain, unique and never a system column", () => {
    const taken = new Set<string>();
    expect(identifierOf("Zuständig", taken)).toBe("zustaendig");
    expect(identifierOf("Zuständig", taken)).toBe("zustaendig_2");
    expect(identifierOf("Straße", taken)).toBe("strasse");
    expect(identifierOf("2. Mahnung", taken)).toBe("f_2_mahnung");
    expect(identifierOf("Revision", taken)).toBe("revision_2");
    expect(identifierOf("Café", taken)).toBe("cafe");
    expect(identifierOf("—", taken)).toBe("feld");
    expect(identifierOf("Crème", taken)).toBe("creme");
    // Names Grids and SQLite keep get a stem of their own, and the next of the same name a number; it always ends.
    expect(identifierOf("Grids Data", taken)).toBe("f_grids_data");
    expect(identifierOf("Grids Data", taken)).toBe("f_grids_data_2");
    expect(identifierOf("sqlite_master", taken)).toBe("f_sqlite_master");
    expect(identifierOf("Main", taken)).toBe("main_2");
    const many = new Set<string>();
    for (const label of ["Grids", "grids", "Grids Data", "SQLite", "sqlite_master", "Main", "Revision"])
      for (let n = 0; n < 20; n++) identifierOf(label, many);
    expect(many.size).toBe(140);
    // Each one is a name the engine accepts for a table or a field.
    for (const id of many) {
      expect(id, id).toMatch(/^[a-z][a-z0-9_]{0,62}$/);
      expect(id, id).not.toMatch(/^(grids|sqlite)(_|$)/);
      expect(["main", "temp", "id", "revision", "state"], id).not.toContain(id);
    }
  });
});
