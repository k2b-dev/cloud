import type { Field } from "../model";

/** One change of a table's fields in the draft, against what is stored. */
export type FieldChange =
  | { kind: "add"; after: Field }
  | { kind: "remove"; before: Field }
  | { kind: "type"; before: Field; after: Field }
  | { kind: "rename"; before: Field; after: Field }
  | { kind: "edit"; before: Field; after: Field }
  | { kind: "order" };

/** The draft of the fields tab: each field by its id, and the order of the ids under `ORDER`. */
export type FieldsDraft = Record<string, Field | string[] | undefined>;
export const ORDER = "__order";

/**
 * The draft of the stored fields. A field of `before` they do not have is named as gone: a new field gets its lasting
 * id when it is saved, and its draft id must not stay behind as one more new field.
 */
export const draftOf = (fields: Field[], before: FieldsDraft = {}): FieldsDraft => ({
  ...Object.fromEntries(Object.keys(before).map((id) => [id, undefined])),
  [ORDER]: fields.map((field) => field.id),
  ...Object.fromEntries(fields.map((field) => [field.id, field])),
});

const fieldAt = (draft: FieldsDraft, id: string): Field | undefined => {
  const value = draft[id];
  return value && !Array.isArray(value) ? value : undefined;
};

/**
 * The fields of a draft in their order: the ids under `ORDER`, then fields added since in the order they came. A new
 * or removed field is one change of its own; the order changes only when a person moves a field.
 */
export const fieldsOf = (draft: FieldsDraft): Field[] => {
  const order = Array.isArray(draft[ORDER]) ? draft[ORDER] : [];
  const added = Object.keys(draft).filter((id) => id !== ORDER && !order.includes(id));
  return [...order, ...added].map((id) => fieldAt(draft, id)).filter((field) => field !== undefined);
};

/** Ids in their order once a dragged row lands on another: it takes that row's place. */
export const moved = (ids: string[], id: string, to: string): string[] => {
  const next = ids.filter((entry) => entry !== id);
  next.splice(next.indexOf(to) + (ids.indexOf(to) > ids.indexOf(id) ? 1 : 0), 0, id);
  return next;
};

type List = Extract<Field, { type: "list" }>;
/** The columns a changed list no longer has: their values go with them. */
export const removedColumns = (before: List, after: List) =>
  before.columns.filter((column) => !after.columns.some((kept) => kept.id === column.id));

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What the draft changes against what is stored, field by field, in the draft's order; a new order last. */
export const changesOf = (stored: FieldsDraft, draft: FieldsDraft): FieldChange[] => {
  const changes: FieldChange[] = [];
  const ids = [...new Set([...Object.keys(draft), ...Object.keys(stored)])].filter((key) => key !== ORDER);
  for (const id of ids) {
    const before = fieldAt(stored, id);
    const after = fieldAt(draft, id);
    if (!before && after) changes.push({ kind: "add", after });
    else if (before && !after) changes.push({ kind: "remove", before });
    else if (before && after && !same(before, after)) {
      if (before.type !== after.type) changes.push({ kind: "type", before, after });
      else if (before.name !== after.name && same({ ...before, name: after.name }, after)) changes.push({ kind: "rename", before, after });
      else changes.push({ kind: "edit", before, after });
    }
  }
  const kept = (order: unknown) => (Array.isArray(order) ? order.filter((id) => fieldAt(stored, id) && fieldAt(draft, id)) : []);
  if (!same(kept(stored[ORDER]), kept(draft[ORDER]))) changes.push({ kind: "order" });
  return changes;
};

/** A new field of a type, with the settings a person most often wants for it. */
export const newField = (type: Field["type"], id: string, name: string, tables: string[]): Field => {
  const base = { id, name };
  switch (type) {
    case "text":
      return { ...base, type, maxLength: 200 };
    case "select":
      return { ...base, type, options: [] };
    case "decimal":
      return { ...base, type, scale: 2 };
    case "money":
      return { ...base, type, currency: "EUR" };
    case "sequence":
      return { ...base, type, format: "#####" };
    case "date":
      return { ...base, type };
    case "reference":
      return { ...base, type, table: tables[0] ?? "" };
    case "person":
      return { ...base, type, multiple: false };
    case "app":
      return { ...base, type, app: "Files" };
    case "list":
      return { ...base, type, maxItems: 100, columns: [{ id: "bezeichnung", name: "Bezeichnung", type: "text", required: true }] };
    case "formula":
      return { ...base, type, expression: "", result: { type: "decimal", scale: 2 }, rounding: "half-up" };
    case "sum":
      return { ...base, type, from: "", of: "" };
    default:
      return { ...base, type };
  }
};

/** The same field as another type: its id, name and requirement stay, the type's settings start fresh. */
export const retyped = (field: Field, type: Field["type"], tables: string[]): Field => ({
  ...newField(type, field.id, field.name, tables),
  ...(field.required ? { required: true } : {}),
});
