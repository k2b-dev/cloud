import { describe, expect, test } from "bun:test";
import { TABLE_CONFIGS } from "../_fixtures/werkstatt";
import { describeField } from "../describe";
import { product } from "../exact";
import { v2Messages } from "../messages";
import type { Field } from "../model";
import { changesOf, draftOf, fieldsOf, newField, ORDER, retyped } from "./schema-change";

const fields = TABLE_CONFIGS.kunden!.fields;
const rabatt = fields.find((field) => field.id === "rabatt")!;

describe("the draft of a table's fields", () => {
  test("a new field is one change and comes last; removing it again is no change", () => {
    const stored = draftOf(fields);
    const added: Field = { id: "neu", name: "Neues Feld", type: "date" };
    const draft = { ...stored, neu: added };
    expect(fieldsOf(draft).at(-1)).toEqual(added);
    expect(changesOf(stored, draft)).toEqual([{ kind: "add", after: added }]);
    expect(changesOf(stored, { ...draft, neu: undefined })).toEqual([]);
  });

  test("a type, a name, a setting and the order are changes of their own kind", () => {
    const stored = draftOf(fields);
    const decimal = retyped(rabatt, "decimal", []);
    expect(changesOf(stored, { ...stored, rabatt: decimal })).toEqual([{ kind: "type", before: rabatt, after: decimal }]);
    const renamed = { ...rabatt, name: "Nachlass" };
    expect(changesOf(stored, { ...stored, rabatt: renamed })).toEqual([{ kind: "rename", before: rabatt, after: renamed }]);
    const longer = { ...rabatt, maxLength: 20 };
    expect(changesOf(stored, { ...stored, rabatt: longer })).toEqual([{ kind: "edit", before: rabatt, after: longer }]);
    const order = fields.map((field) => field.id).reverse();
    expect(changesOf(stored, { ...stored, [ORDER]: order })).toEqual([{ kind: "order" }]);
  });

  test("a field that goes is one change, and the order of the others stays", () => {
    const stored = draftOf(fields);
    expect(changesOf(stored, { ...stored, rabatt: undefined })).toEqual([{ kind: "remove", before: rabatt }]);
  });
});

describe("the example of a formula column", () => {
  test("multiplies exactly and rounds once to the result's digits", () => {
    expect(product("2.500", "84.0336", 2, "half-up")).toEqual({ exact: "210.084", rounded: "210.08" });
    expect(product("3.000", "0.3333", 2, "half-up")).toEqual({ exact: "0.9999", rounded: "1.00" });
    expect(product("3.000", "0.3333", 2, "toward-zero")).toEqual({ exact: "0.9999", rounded: "0.99" });
    // a tie goes to the even digit with half-even, up with half-up
    expect(product("1.000", "0.125", 2, "half-even")).toEqual({ exact: "0.125", rounded: "0.12" });
    expect(product("1.000", "0.125", 2, "half-up")).toEqual({ exact: "0.125", rounded: "0.13" });
    expect(product("-1.000", "0.125", 2, "half-up")).toEqual({ exact: "-0.125", rounded: "-0.13" });
  });
});

describe("a formula field", () => {
  test("starts as a decimal of 2 digits, rounded commercially, and names what it gives", () => {
    expect(newField("formula", "neu", "Neu", [])).toMatchObject({ result: { type: "decimal", scale: 2 }, rounding: "half-up" });
    const offen = TABLE_CONFIGS.rechnungen!.fields.find((field) => field.id === "offen")!;
    const words = describeField(offen, v2Messages.resolve(["de"]).t).map((part) => part.text);
    expect(words).toContain("Brutto − Bezahlt");
    expect(words).toContain("EUR");
  });
});
