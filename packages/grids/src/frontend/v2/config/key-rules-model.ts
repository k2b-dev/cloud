import type { TableRules } from "../../../engine/model";
import type { Field } from "../model";
import { type Clause, conditionOf, draftOf, ruleFields } from "./rules-model";

/**
 * The two rules of a table that compare records with each other, as the tab "Regeln" edits them: `unique` (a
 * combination of field values occurs once among the records that match an optional condition) and `noOverlap` (the
 * periods of the records that point to the same record do not overlap). The condition is one clause, as a check's;
 * a rule with another condition (written through the API) keeps its sentence and can be deleted, not edited here.
 * Plain data, also on the server.
 */

export type UniqueRule = NonNullable<TableRules["unique"]>[number];
export type OverlapRule = NonNullable<TableRules["noOverlap"]>[number];
export type KeyKind = "unique" | "noOverlap";
export type KeyDraft =
  | { kind: "unique"; name: string; fields: string[]; when?: Clause; message: string }
  | { kind: "noOverlap"; name: string; reference: string; start: string; end: string; when?: Clause; message: string };

/** As the engine: a table holds at most this many rules of each kind (`engine/schema.ts`). */
export const RULES_PER_KIND = 100;
/** As the engine: a rule's name. */
const NAME = /^[a-z][a-z0-9_]{0,62}$/;
/** As the engine: a rule's message has at most this many characters (`engine/schema.ts`, `key-rules-model.test.ts`). */
export const MESSAGE_MAX = 500;

/** Every rule name of a table: checks, uniqueness and overlap rules share one set of names. */
export const ruleNames = (rules: TableRules) => [
  ...(rules.checks ?? []).map((rule) => rule.name),
  ...(rules.unique ?? []).map((rule) => rule.name),
  ...(rules.noOverlap ?? []).map((rule) => rule.name),
];

/** Fields that can form a key: one stored value per record that compares (no list, file, app, long text or people). */
export const keyFields = (fields: readonly Field[]) => [
  ...ruleFields(fields).filter(
    // a sum over a list is stored; a sum over the records that point here is worked out on read. A sum names what it
    // adds up by its label, as the screens show it (`v2/schema-map.ts`): the list's, or the other table's
    (field) => field.type !== "sum" || fields.some((other) => other.type === "list" && other.name === field.from),
  ),
  ...fields.filter((field) => field.type === "person" && !field.multiple),
];
export const referenceFields = (fields: readonly Field[]) => fields.filter((field) => field.type === "reference");
export const dateFields = (fields: readonly Field[]) => fields.filter((field) => field.type === "date");
/** The fields a period can end with: another date with the same time setting as its start. */
export const endFields = (fields: readonly Field[], start: string) => {
  const from = fields.find((field) => field.id === start);
  const timed = from?.type === "date" && !!from.time;
  return dateFields(fields).filter((field) => field.id !== start && field.type === "date" && !!field.time === timed);
};
/** A period needs a reference and two dates with the same time setting. */
export const canOverlap = (fields: readonly Field[]) =>
  referenceFields(fields).length > 0 && dateFields(fields).some((field) => endFields(fields, field.id).length > 0);

/** A new rule of a kind, with the table's first fitting fields. */
export const newKeyDraft = (kind: KeyKind, name: string, fields: readonly Field[]): KeyDraft => {
  if (kind === "unique") return { kind, name, fields: [], message: "" };
  const start = dateFields(fields).find((field) => endFields(fields, field.id).length > 0)?.id ?? "";
  return {
    kind,
    name,
    reference: referenceFields(fields)[0]?.id ?? "",
    start,
    end: endFields(fields, start)[0]?.id ?? "",
    message: "",
  };
};

/** The condition of a stored rule as one clause; undefined when it has no condition, null when it has another shape. */
const clauseOf = (rule: UniqueRule | OverlapRule): Clause | undefined | null => {
  if (!rule.when) return undefined;
  const shape = draftOf(rule.when);
  return shape && !shape.when ? shape.then : null;
};

/** The tab's draft of a stored rule; undefined when its condition is not one clause (written elsewhere). */
export function keyDraftOf(kind: "unique", rule: UniqueRule): KeyDraft | undefined;
export function keyDraftOf(kind: "noOverlap", rule: OverlapRule): KeyDraft | undefined;
export function keyDraftOf(kind: KeyKind, rule: UniqueRule | OverlapRule): KeyDraft | undefined {
  const when = clauseOf(rule);
  if (when === null) return undefined;
  const condition = when ? { when } : {};
  if (kind === "unique") {
    const { fields } = rule as UniqueRule;
    return { kind, name: rule.name, fields: [...fields], message: rule.message, ...condition };
  }
  const { reference, start, end } = rule as OverlapRule;
  return { kind, name: rule.name, reference, start, end, message: rule.message, ...condition };
}

/** Whether a stored rule can be edited here. */
export const editable = (rule: UniqueRule | OverlapRule) => clauseOf(rule) !== null;

/** The draft as the engine stores it. */
export const keyRuleOf = (draft: KeyDraft, fields: readonly Field[]): UniqueRule | OverlapRule => {
  const when = draft.when ? { when: conditionOf(draft.when, fields) } : {};
  const message = draft.message.trim();
  return draft.kind === "unique"
    ? { name: draft.name, fields: draft.fields, ...when, message }
    : { name: draft.name, reference: draft.reference, start: draft.start, end: draft.end, ...when, message };
};

/** The rules with the draft in place of the rule it was opened from (`original`), or added at the end. */
export const withKeyRule = (rules: TableRules, draft: KeyDraft, fields: readonly Field[], original?: string): TableRules => {
  const rule = keyRuleOf(draft, fields);
  if (draft.kind === "unique") {
    const list = rules.unique ?? [];
    const known = original !== undefined && list.some((entry) => entry.name === original);
    const unique = known ? list.map((entry) => (entry.name === original ? (rule as UniqueRule) : entry)) : [...list, rule as UniqueRule];
    return { ...rules, unique };
  }
  const list = rules.noOverlap ?? [];
  const known = original !== undefined && list.some((entry) => entry.name === original);
  const noOverlap = known ? list.map((entry) => (entry.name === original ? (rule as OverlapRule) : entry)) : [...list, rule as OverlapRule];
  return { ...rules, noOverlap };
};

/** The rules without one rule of a kind. */
export const withoutKeyRule = (rules: TableRules, kind: KeyKind, name: string): TableRules =>
  kind === "unique"
    ? { ...rules, unique: (rules.unique ?? []).filter((rule) => rule.name !== name) }
    : { ...rules, noOverlap: (rules.noOverlap ?? []).filter((rule) => rule.name !== name) };

/** What is wrong with a name before the base is asked: its form, or another rule of the table that has it. */
export const nameProblem = (name: string, rules: TableRules, original?: string): "nameFormat" | "nameTaken" | undefined => {
  if (!NAME.test(name)) return "nameFormat";
  return ruleNames(rules).some((taken) => taken === name && taken !== original) ? "nameTaken" : undefined;
};

/** What is wrong with a message before the base is asked: it is longer than the engine keeps. */
export const messageProblem = (message: string): "messageTooLong" | undefined =>
  message.trim().length > MESSAGE_MAX ? "messageTooLong" : undefined;

/** Where a draft is incomplete: its fields; the condition is checked as a clause by the tab. */
export const keyFieldsReady = (draft: KeyDraft) =>
  draft.kind === "unique" ? draft.fields.length > 0 : draft.reference !== "" && draft.start !== "" && draft.end !== "";

/** The part of the editor a refusal of the base belongs to. */
export type RefusalPlace = "name" | "reference" | "fields" | "when";
/** The words of a refusal, by the key of the tab's catalog and the field it names. */
export type RefusalAt = {
  at: RefusalPlace;
  key:
    | "nameTaken"
    | "nameCollides"
    | "needsReference"
    | "needsDates"
    | "repeatsField"
    | "notAKeyField"
    | "tooLarge"
    | "draftNeedsFinalise"
    | "notStored"
    | "keyRepeatsSaved"
    | "overlapsSaved";
  field?: string;
};

/**
 * A refusal of the base at the part of the editor it is about. The engine refuses a schema in English with the rule's
 * and the field's identifiers (`engine/schema.ts`), and existing records with a code (`v2/tables.ts`); anything else
 * stays the tab's general refusal.
 */
export const refusalAt = (code: string | undefined, message: string | undefined, kind: KeyKind): RefusalAt | undefined => {
  if (code === "SCHEMA_UNIQUE") return { at: "fields", key: "keyRepeatsSaved" };
  if (code === "SCHEMA_SCHEMA_ROWS") return { at: "fields", key: kind === "unique" ? "keyRepeatsSaved" : "overlapsSaved" };
  const text = (message ?? "").replace(/^invalid schema: /, "");
  if (/ rule [a-z0-9_]+ twice$/.test(text)) return { at: "name", key: "nameTaken" };
  if (/^generated schema object .* collides/.test(text)) return { at: "name", key: "nameCollides" };
  if (/ needs a reference field$/.test(text)) return { at: "reference", key: "needsReference" };
  if (/ needs two distinct dates/.test(text)) return { at: "fields", key: "needsDates" };
  if (/ repeats a field$/.test(text)) return { at: "fields", key: "repeatsField" };
  const scalar = / needs stored scalar fields: ([a-z0-9_]+)$/.exec(text);
  if (scalar) return { at: "fields", key: "notAKeyField", field: scalar[1] };
  if (/ is too large$/.test(text)) return { at: "when", key: "tooLarge" };
  if (/draft condition without finalisation/.test(text)) return { at: "when", key: "draftNeedsFinalise" };
  const notStored = /cannot use non-stored field ([a-z0-9_]+)/.exec(text);
  if (notStored) return { at: "when", key: "notStored", field: notStored[1] };
  return undefined;
};
