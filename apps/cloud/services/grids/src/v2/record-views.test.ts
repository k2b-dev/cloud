import { describe, expect, test } from "bun:test";
import { GridsBase } from "../engine/base";
import { MemoryHost } from "../engine/memory-store";
import type { BaseSchema } from "../engine/model";
import { recordTitle, viewTable } from "../frontend/v2/record-values";
import { defaultDisplay, type V2Display } from "../frontend/v2/views/view-model";
import { readNaming, readRecord } from "./record-views";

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
    const loan = await engine.insert(anna, table.name, { notiz: "bis Freitag", gegenstand: drill });
    const shown = viewTable(table, engine.schema.tables, 1, true);

    const before = await readRecord(engine, table, loan);
    expect(before?.titleField).toBeNull();
    expect(recordTitle(shown, before!.record, { gegenstand: { [String(drill)]: "Akkuschrauber" } }, before!.titleField)).toBe(
      "bis Freitag",
    );

    await engine.writeOwn(anna, [{ kind: "display.set", table: table.name, value: { ...defaultDisplay(table), title: "gegenstand" } }]);
    const read = await readRecord(engine, table, loan);
    expect(read?.titleField).toBe("gegenstand");
    expect(read?.titles).toEqual({ gegenstand: "Akkuschrauber" });
    const titles = { gegenstand: { [String(drill)]: read!.titles.gegenstand! } };
    expect(recordTitle(shown, read!.record, titles, read!.titleField)).toBe("Akkuschrauber");
    // a title it could not read leaves the head as before
    expect(recordTitle(shown, read!.record, {}, read!.titleField)).toBe("bis Freitag");
  });

  test("a chosen second text names the record, and the chosen facts come in their order; nothing chosen stays open", async () => {
    const goods: BaseSchema = {
      version: 1,
      tables: [
        {
          name: "artikel",
          label: "Artikel",
          fields: [
            { name: "kennung", label: "Kennung", type: "text" },
            { name: "name", label: "Name", type: "text" },
            { name: "preis", label: "Preis", type: "money", currency: "EUR" },
            { name: "lager", label: "Lager", type: "text" },
          ],
          rules: {},
        },
      ],
    };
    const engine = await GridsBase.create(new MemoryHost(), "b", goods, () => "2026-12-03T10:00:00.000Z");
    const table = engine.schema.tables[0]!;
    const id = await engine.insert(anna, table.name, { kennung: "A-17", name: "Speiche", preis: 120, lager: "Regal 4" });
    const shown = viewTable(table, engine.schema.tables, 1, true);
    const naming = async () => {
      const read = (await readRecord(engine, table, id))!;
      expect(await readNaming(engine, table)).toEqual({ titleField: read.titleField, factFields: read.factFields });
      return { title: recordTitle(shown, read.record, {}, read.titleField), facts: read.factFields };
    };
    const store = (value: Partial<V2Display>) =>
      engine.writeOwn(anna, [{ kind: "display.set", table: table.name, value: { ...defaultDisplay(table), ...value } }]);

    expect(await naming()).toEqual({ title: "A-17", facts: null });
    await store({ title: "name", facts: ["lager", "preis"] });
    expect(await naming()).toEqual({ title: "Speiche", facts: ["lager", "preis"] });
    // saving another setting stores an empty list of facts: that chose none
    await store({ title: "name" });
    expect(await naming()).toEqual({ title: "Speiche", facts: null });
    // a chosen field that is empty leaves the name to the next one that holds something
    await engine.update(anna, table.name, id, { name: "" });
    expect((await naming()).title).toBe("A-17");
  });
});
