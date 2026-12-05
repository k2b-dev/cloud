import { describe, expect, test } from "bun:test";
import type { TableRules } from "../../../engine/model";
import type { Field } from "../model";
import {
  canOverlap,
  editable,
  endFields,
  keyDraftOf,
  keyFields,
  nameProblem,
  newKeyDraft,
  refusalAt,
  ruleNames,
  withKeyRule,
  withoutKeyRule,
} from "./key-rules-model";

// The uniqueness and overlap rules as the tab "Regeln" edits them: which fields fit, a draft and the rule it stores,
// one set of names for all three kinds, and a refusal of the base at the part of the rule it is about.

const fields: Field[] = [
  { id: "kunde", name: "Kunde", type: "reference", table: "Kunden" },
  { id: "beginn", name: "Beginn", type: "date", time: true },
  { id: "ende", name: "Ende", type: "date", time: true },
  { id: "tag", name: "Tag", type: "date" },
  { id: "nummer", name: "Nummer", type: "text" },
  { id: "notiz", name: "Notiz", type: "longtext" },
  { id: "leute", name: "Leute", type: "person", multiple: true },
  { id: "chef", name: "Chef", type: "person" },
  { id: "zeilen", name: "Zeilen", type: "list", columns: [], maxItems: 10 },
  { id: "summe", name: "Summe", type: "sum", from: "zeilen", of: "betrag" },
  { id: "bezahlt", name: "Bezahlt", type: "sum", from: "zahlungen", of: "betrag" },
];
const rules: TableRules = {
  checks: [{ name: "regel_1", when: { op: "empty", ref: "nummer" }, message: "A" }],
  unique: [{ name: "nummer_einmal", fields: ["nummer"], message: "B" }],
  noOverlap: [{ name: "frei", reference: "kunde", start: "beginn", end: "ende", message: "C" }],
};

describe("fields a rule can take", () => {
  test("a key takes one stored value per record: no long text, list, several people or sum over other records", () => {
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
