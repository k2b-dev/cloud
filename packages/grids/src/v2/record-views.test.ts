import { describe, expect, test } from "bun:test";
import { GridsBase } from "../engine/base";
import { MemoryHost } from "../engine/memory-store";
import type { BaseSchema } from "../engine/model";
import { recordTitle, viewTable } from "../frontend/v2/record-values";
import { defaultDisplay } from "../frontend/v2/views/view-model";
import { readRecord } from "./record-views";

// What a record's page reads beside the record, on an engine in process: the titles of the records it points to.

const schema: BaseSchema = {
  version: 1,
  tables: [
    {
      name: "gutschriften",
      label: "Gutschriften",
      fields: [
        // a text field before the number: a reference's title would be this text
        { name: "betreff", label: "Betreff", type: "text" },
        { name: "nr", label: "Nr.", type: "sequence", prefix: "GS-", width: 3 },
        {
          name: "zeilen",
          label: "Zeilen",
          type: "list",
          maxItems: 10,
          fields: [{ name: "menge", label: "Menge", type: "decimal", scale: 0 }],
        },
        { name: "betrag", label: "Betrag", type: "money", currency: "EUR" },
        { name: "reverses_id", label: "Storno zu", type: "reference", table: "gutschriften" },
      ],
      rules: {
        finalise: { sequenceField: "nr" },
        reversal: { negate: ["betrag"], invert: { list: "zeilen", column: "menge" } },
      },
    },
  ],
};
const anna = { id: "account:anna" };

describe("readRecord", () => {
  test("a reversal names the record it cancels by its number, also where a text field comes first", async () => {
    const engine = await GridsBase.create(new MemoryHost(), "b", schema, () => "2026-12-03T10:00:00.000Z");
    const original = await engine.insert(anna, "gutschriften", { betreff: "Rabatt", zeilen: [{ menge: 2 }], betrag: 500 });
    await engine.finalise(anna, "gutschriften", original);
    const reversal = await engine.reverse(anna, "gutschriften", original);
    const read = await readRecord(engine, engine.schema.tables[0]!, reversal);
    expect(read?.titles).toEqual({ reverses_id: "GS-001" });
  });
});

describe("a record named by a reference", () => {
  const loans: BaseSchema = {
    version: 1,
    tables: [
      { name: "gegenstaende", label: "Gegenstände", fields: [{ name: "name", label: "Name", type: "text" }], rules: {} },
      {
        name: "ausleihen",
        label: "Ausleihen",
        fields: [
          // a text before the reference: without the display's choice the head would read the note
          { name: "notiz", label: "Notiz", type: "text" },
          { name: "zweck", label: "Zweck", type: "text" },
          { name: "gegenstand", label: "Gegenstand", type: "reference", table: "gegenstaende" },
        ],
        rules: {},
      },
    ],
  };

  test("its page reads the display's title field in the same statement and heads it with the referenced title", async () => {
    const engine = await GridsBase.create(new MemoryHost(), "b", loans, () => "2026-12-03T10:00:00.000Z");
    const items = engine.schema.tables[0]!;
    const table = engine.schema.tables[1]!;
    const drill = await engine.insert(anna, items.name, { name: "Akkuschrauber" });
    const loan = await engine.insert(anna, table.name, { notiz: "bis Freitag", gegenstand: drill, zweck: "Reparatur" });
    const shown = viewTable(table, engine.schema.tables, 1, true);

    const before = await readRecord(engine, table, loan);
    expect(before?.titleField).toBeNull();
    expect(before?.factFields).toBeNull();
    await engine.writeOwn(anna, [
      { kind: "display.set", table: table.name, value: { ...defaultDisplay(table), title: "zweck", facts: ["gegenstand", "notiz"] } },
    ]);
    const configured = await readRecord(engine, table, loan);
    expect(configured?.factFields).toEqual(["gegenstand", "notiz"]);
    expect(recordTitle(shown, configured!.record, {}, configured?.titleField)).toBe("Reparatur");
    expect(recordTitle(shown, before!.record, { gegenstand: { [String(drill)]: "Akkuschrauber" } }, before!.titleField)).toBe(
      "bis Freitag",
    );

    await engine.writeOwn(anna, [{ kind: "display.set", table: table.name, value: { ...defaultDisplay(table), title: "gegenstand" } }]);
    const read = await readRecord(engine, table, loan);
    expect(read?.titleField).toBe("gegenstand");
    expect(read?.factFields).toEqual([]);
    expect(read?.titles).toEqual({ gegenstand: "Akkuschrauber" });
    const titles = { gegenstand: { [String(drill)]: read!.titles.gegenstand! } };
    expect(recordTitle(shown, read!.record, titles, read!.titleField)).toBe("Akkuschrauber");
    // a title it could not read leaves the head as before
    expect(recordTitle(shown, read!.record, {}, read!.titleField)).toBe("bis Freitag");
  });
});
