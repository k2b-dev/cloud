import { describe, expect, test } from "bun:test";
import type { BaseSchema, TableRules } from "../../../engine/model";
import { TableRulesSchema } from "../../../engine/schema";
import { fieldsOfTable } from "../../../v2/schema-map";
import type { Field } from "../model";
import {
  canOverlap,
  editable,
  endFields,
  keyDraftOf,
  keyFields,
  MESSAGE_MAX,
  messageProblem,
  nameProblem,
  newKeyDraft,
  refusalAt,
  ruleNames,
  withKeyRule,
  withoutKeyRule,
} from "./key-rules-model";
import { VALUE_TEXT_MAX, valueProblem } from "./rules-model";

// The uniqueness and overlap rules as the tab "Regeln" edits them: which fields fit, a draft and the rule it stores,
// one set of names for all three kinds, and a refusal of the base at the part of the rule it is about.

// the fields as the screens get them: mapped from a base schema (`v2/schema-map.ts`), so a sum names its list and
// the other table by their labels, as in the running app
const schema: BaseSchema = {
  version: 1,
  tables: [
    { name: "kunden", label: "Kunden", fields: [{ name: "name", label: "Name", type: "text" }], rules: {} },
    {
      name: "termine",
      label: "Termine",
      fields: [
        { name: "kunde", label: "Kunde", type: "reference", table: "kunden" },
        { name: "beginn", label: "Beginn", type: "date", time: true },
        { name: "ende", label: "Ende", type: "date", time: true },
        { name: "tag", label: "Tag", type: "date" },
        { name: "nummer", label: "Nummer", type: "text" },
        { name: "notiz", label: "Notiz", type: "longtext" },
        { name: "leute", label: "Leute", type: "person", multiple: true },
        { name: "chef", label: "Chef", type: "person" },
        {
          name: "zeilen",
          label: "Positionen",
          type: "list",
          maxItems: 10,
          fields: [{ name: "betrag", label: "Betrag", type: "money", currency: "EUR" }],
        },
        { name: "summe", label: "Summe", type: "sum", list: "zeilen", of: "betrag", currency: "EUR" },
        { name: "bezahlt", label: "Bezahlt", type: "refsum", table: "zahlungen", ref: "termin", of: "betrag", currency: "EUR" },
      ],
      rules: {},
    },
    {
      name: "zahlungen",
      label: "Zahlungen",
      fields: [
        { name: "termin", label: "Termin", type: "reference", table: "termine" },
        { name: "betrag", label: "Betrag", type: "money", currency: "EUR" },
      ],
      rules: {},
    },
  ],
};
const fields: Field[] = fieldsOfTable(schema, "termine");
const rules: TableRules = {
  checks: [{ name: "regel_1", when: { op: "empty", ref: "nummer" }, message: "A" }],
  unique: [{ name: "nummer_einmal", fields: ["nummer"], message: "B" }],
  noOverlap: [{ name: "frei", reference: "kunde", start: "beginn", end: "ende", message: "C" }],
};

describe("fields a rule can take", () => {
  test("a key takes one stored value per record: no long text, list, several people or sum over other records", () => {
    // the sum over the list "Positionen" is stored; the sum over the payments that point here is not
    expect(fields.find((field) => field.id === "summe")).toMatchObject({ type: "sum", from: "Positionen" });
    expect(keyFields(fields).map((field) => field.id)).toEqual(["kunde", "beginn", "ende", "tag", "nummer", "summe", "chef"]);
  });
  test("a period ends with another date of the same time setting", () => {
    expect(endFields(fields, "beginn").map((field) => field.id)).toEqual(["ende"]);
    expect(endFields(fields, "tag")).toEqual([]);
    expect(canOverlap(fields)).toBe(true);
    expect(canOverlap(fields.filter((field) => field.id !== "ende"))).toBe(false);
    expect(newKeyDraft("noOverlap", "regel_2", fields)).toEqual({
      kind: "noOverlap",
      name: "regel_2",
      reference: "kunde",
      start: "beginn",
      end: "ende",
      message: "",
    });
  });
});

describe("drafts and names", () => {
  test("a draft stores its rule in place of the one it was opened from, and a one-clause condition comes back", () => {
    const next = withKeyRule(
      rules,
      { kind: "unique", name: "nummer_offen", fields: ["nummer", "kunde"], when: { field: "tag", op: "empty" }, message: " D " },
      fields,
      "nummer_einmal",
    );
    expect(next.unique).toEqual([{ name: "nummer_offen", fields: ["nummer", "kunde"], when: { op: "empty", ref: "tag" }, message: "D" }]);
    expect(keyDraftOf("unique", next.unique![0]!)).toEqual({
      kind: "unique",
      name: "nummer_offen",
      fields: ["nummer", "kunde"],
      when: { field: "tag", op: "empty" },
      message: "D",
    });
    expect(withoutKeyRule(next, "unique", "nummer_offen").unique).toEqual([]);
  });
  test("a rule with another condition keeps its sentence and is not edited here", () => {
    const written = {
      ...rules.noOverlap![0]!,
      when: {
        op: "and" as const,
        args: [
          { op: "empty" as const, ref: "tag" },
          { op: "empty" as const, ref: "nummer" },
        ],
      },
    };
    expect(editable(written)).toBe(false);
    expect(keyDraftOf("noOverlap", written)).toBeUndefined();
  });
  test("checks, uniqueness and overlap rules share one set of names", () => {
    expect(ruleNames(rules)).toEqual(["regel_1", "nummer_einmal", "frei"]);
    expect(nameProblem("frei", rules)).toBe("nameTaken");
    expect(nameProblem("regel_1", rules)).toBe("nameTaken");
    expect(nameProblem("frei", rules, "frei")).toBeUndefined();
    expect(nameProblem("Frei", rules)).toBe("nameFormat");
    expect(nameProblem("", rules)).toBe("nameFormat");
  });
});

describe("a refusal of the base at its part of the rule", () => {
  test("the engine's words and the service's codes find their place; anything else stays general", () => {
    expect(refusalAt("BAD_INPUT", "termine rule frei twice", "noOverlap")).toEqual({ at: "name", key: "nameTaken" });
    expect(refusalAt("BAD_INPUT", "generated schema object x collides; rename the table, field or rule", "unique")).toEqual({
      at: "name",
      key: "nameCollides",
    });
    expect(refusalAt("BAD_INPUT", "rechnungen rule regel_2 needs stored scalar fields: offen", "unique")).toEqual({
      at: "fields",
      key: "notAKeyField",
      field: "offen",
    });
    expect(refusalAt("BAD_INPUT", "termine rule frei needs two distinct dates with the same time setting", "noOverlap")).toEqual({
      at: "fields",
      key: "needsDates",
    });
    expect(refusalAt("BAD_INPUT", "rule frei cannot use non-stored field bezahlt", "noOverlap")).toEqual({
      at: "when",
      key: "notStored",
      field: "bezahlt",
    });
    expect(refusalAt("SCHEMA", "invalid schema: termine uses a draft condition without finalisation", "noOverlap")).toEqual({
      at: "when",
      key: "draftNeedsFinalise",
    });
    expect(refusalAt("SCHEMA_UNIQUE", "duplicate", "unique")).toEqual({ at: "fields", key: "keyRepeatsSaved" });
    expect(refusalAt("SCHEMA_SCHEMA_ROWS", "rows", "noOverlap")).toEqual({ at: "fields", key: "overlapsSaved" });
    expect(refusalAt("VALIDATION_FAILED", "Invalid request", "unique")).toBeUndefined();
  });
});

describe("the engine's limits, said before the base is asked", () => {
  const check = (message: string, value: { text: string } | { const: string }) =>
    TableRulesSchema.safeParse({
      checks: [{ name: "regel_1", when: { op: "eq", args: [{ ref: "nummer" }, value] }, message }],
    }).success;
  test("a message of more characters than the engine keeps is refused at the field, as the engine would", () => {
    expect(MESSAGE_MAX).toBe(500);
    expect(messageProblem("a".repeat(MESSAGE_MAX))).toBeUndefined();
    expect(check("a".repeat(MESSAGE_MAX), { text: "x" })).toBe(true);
    expect(messageProblem("a".repeat(MESSAGE_MAX + 1))).toBe("messageTooLong");
    expect(check("a".repeat(MESSAGE_MAX + 1), { text: "x" })).toBe(false);
  });
  test("a typed text or number the engine would not take is refused at the value", () => {
    const text = (value: string) => valueProblem({ field: "nummer", op: "eq", value }, fields);
    expect(text("a".repeat(VALUE_TEXT_MAX))).toBeUndefined();
    expect(check("A", { text: "a".repeat(VALUE_TEXT_MAX) })).toBe(true);
    expect(text("a".repeat(VALUE_TEXT_MAX + 1))).toBe("valueTooLong");
    expect(check("A", { text: "a".repeat(VALUE_TEXT_MAX + 1) })).toBe(false);
    const amount = (value: string) => valueProblem({ field: "summe", op: "gt", value }, fields);
    for (const [value, taken] of [
      ["123456789012345.123456789012", true],
      ["-1.5", true],
      ["1234567890123456", false],
      ["1.1234567890123", false],
      ["12.", false],
    ] as const) {
      expect(amount(value) === undefined).toBe(taken);
      expect(check("A", { const: value })).toBe(taken);
    }
    // a field compared with another field, or a clause without a value, has nothing typed to check
    expect(valueProblem({ field: "summe", op: "gt", other: "bezahlt" }, fields)).toBeUndefined();
    expect(valueProblem({ field: "nummer", op: "empty" }, fields)).toBeUndefined();
  });
});
