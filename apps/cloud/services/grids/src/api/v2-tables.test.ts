import { describe, expect, test } from "bun:test";
import { TABLE_CONFIGS } from "../frontend/v2/_fixtures/werkstatt";
import type { Field } from "../frontend/v2/model";
import { FieldsChangeSchema } from "./v2-tables";

// The API takes a table's fields as the v2 screens edit them: a setting the screens save but the API refuses would
// fail only against the running service, never in the screens' own tests (their store is a fixture).
describe("v2 table fields API", () => {
  test("takes every field of the screens' fixtures", () => {
    for (const config of Object.values(TABLE_CONFIGS))
      expect(FieldsChangeSchema.safeParse({ version: 1, fields: config.fields }).error, config.id).toBeUndefined();
  });

  test("takes a choice's colours of the platform palette, and nothing else as a colour", () => {
    const choice: Field = { id: "zahlungsart", name: "Zahlungsart", type: "select", options: ["Karte", "Bar"], colors: { Karte: "blue" } };
    expect(FieldsChangeSchema.safeParse({ version: 1, fields: [choice] }).success).toBe(true);
    const own = { ...choice, colors: { Karte: "#2563eb" } };
    expect(FieldsChangeSchema.safeParse({ version: 1, fields: [own] }).success).toBe(false);
  });
});
