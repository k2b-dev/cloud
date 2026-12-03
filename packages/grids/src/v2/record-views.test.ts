import { describe, expect, test } from "bun:test";
import { GridsBase } from "../engine/base";
import { MemoryHost } from "../engine/memory-store";
import type { BaseSchema } from "../engine/model";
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
