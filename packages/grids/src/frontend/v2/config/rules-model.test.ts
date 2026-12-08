import { describe, expect, test } from "bun:test";
import type { Condition } from "../../../engine/model";
import type { Field } from "../model";
import { draftOf, freeRuleName, opsOf, type RuleWords, ruleCondition, sentence } from "./rules-model";

const fields: Field[] = [
  { id: "bestellnummer", name: "Bestellnummer", type: "text" },
  { id: "datum", name: "Datum", type: "date" },
  { id: "leistungsdatum", name: "Leistungsdatum", type: "date" },
  { id: "netto", name: "Netto", type: "sum", from: "positionen", of: "netto" },
  { id: "ust", name: "USt", type: "money", currency: "EUR" },
  { id: "brutto", name: "Brutto", type: "money", currency: "EUR" },
  { id: "kunde", name: "Kunde", type: "reference", table: "kunden" },
];
const words: RuleWords = {
  empty: "ist leer",
  filled: "ist nicht leer",
  is: "ist",
  isNot: "ist nicht",
  and: "und",
  or: "oder",
  not: "nicht",
  draft: "nicht finalisiert",
  when: "Wenn",
  then: "dann",
  locale: "de",
};

describe("rules", () => {
  test("any rule reads as a sentence in the fields' names", () => {
    const brutto: Condition = {
      op: "or",
      args: [
        { op: "empty", ref: "brutto" },
        { op: "eq", args: [{ ref: "brutto" }, { op: "add", args: [{ ref: "netto" }, { ref: "ust" }] }] },
      ],
    };
    expect(sentence(brutto, fields, words)).toBe("Brutto ist leer oder Brutto = Netto + USt");
    expect(sentence({ op: "lte", args: [{ ref: "leistungsdatum" }, { ref: "datum" }] }, fields, words)).toBe("Leistungsdatum ≤ Datum");
    expect(sentence({ op: "gt", args: [{ ref: "brutto" }, { const: "1250.5" }] }, fields, words)).toBe("Brutto > 1.250,5");
  });

  test("Wenn A, dann B is stored as nicht A oder B and read back as it was drafted", () => {
    const draft = {
      when: { field: "bestellnummer", op: "empty" as const },
      then: { field: "datum", op: "gte" as const, other: "leistungsdatum" },
      message: "…",
    };
    const condition = ruleCondition(draft, fields);
    expect(condition).toEqual({
      op: "or",
      args: [
        { op: "not", arg: { op: "empty", ref: "bestellnummer" } },
        { op: "gte", args: [{ ref: "datum" }, { ref: "leistungsdatum" }] },
      ],
    });
    expect(draftOf(condition)).toEqual({ when: draft.when, then: draft.then });
    expect(sentence(condition, fields, words)).toBe("Wenn Bestellnummer ist leer, dann Datum ≥ Leistungsdatum");
    // a number is a decimal constant, a text a text
    expect(ruleCondition({ then: { field: "ust", op: "gte", value: "0" }, message: "" }, fields)).toEqual({
      op: "gte",
      args: [{ ref: "ust" }, { const: "0" }],
    });
    expect(ruleCondition({ then: { field: "bestellnummer", op: "ne", value: "?" }, message: "" }, fields)).toEqual({
      op: "ne",
      args: [{ ref: "bestellnummer" }, { text: "?" }],
    });
  });

  test("a rule of another shape is no draft; a reference is only set or not; new rules take a free name", () => {
    expect(draftOf({ op: "and", args: [{ op: "draft" }, { op: "empty", ref: "ust" }] })).toBeUndefined();
    expect(opsOf(fields.find((field) => field.id === "kunde"))).toEqual(["empty", "filled"]);
    expect(freeRuleName(["regel_1", "brutto", "regel_3"])).toBe("regel_2");
  });
});
