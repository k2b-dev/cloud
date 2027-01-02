import { sql } from "@k2b/cloud";
import { authorizedId } from "@k2b/cloud/server";
import {
  applyTextChanges,
  changeProperty,
  noteBody,
  PROPERTY_BLOCK_NAME,
  readProperties,
  writtenValue,
} from "@k2b/editor/markdown/lib/property-block";
import { readValue, type ValueKind } from "@k2b/editor/values";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import type { NotebookActivityAction } from "../lib/activity-actions";
import type { NoteEditOperation } from "../lib/note-edit";
import {
  type NoteProperty,
  PROPERTY_LIMIT,
  PROPERTY_NAME_MAX,
  propertyEdit,
  propertyKey,
  propertyName,
  samePropertyName,
} from "../lib/note-properties";
import { propertyMessages } from "../lib/property-messages";
import type { NotebookPermissions } from "../permissions";
import { type NotebookActivityIdentity, record } from "./activity";
import { notebookServiceMessages } from "./messages";
import { invalidated, workspaceTransaction } from "./workspace-events";

// ==========================
// The properties of a notebook: key, name, kind and place. This table is their only home; a note holds keys and values.
// Reading the notebook reads them, writing it changes them. No change here writes to a note, so a locked note keeps its
// text and still shows the new name.
// ==========================

const messages = (locale?: string) => notebookServiceMessages.resolve(locale ? [locale] : []).t;

/** Everybody who asks for the properties of a notebook asks here: a deleted one is not among them (`deleted` below). */
const select = (notebookId: string, tx: TransactionSQL | typeof sql = sql) => tx<NoteProperty[]>`
  SELECT key, name, kind FROM notebooks.note_properties
  WHERE notebook_id = ${notebookId}::uuid AND deleted_at IS NULL
  ORDER BY position, key
  LIMIT ${PROPERTY_LIMIT}
`;

/**
 * What was deleted, the last one first. Its row keeps the key under which notes still hold values, so that they come back
 * with its last name and no other property ever gets them.
 */
const deleted = (notebookId: string, tx: TransactionSQL) => tx<Pick<NoteProperty, "key" | "name">[]>`
  SELECT key, name FROM notebooks.note_properties
  WHERE notebook_id = ${notebookId}::uuid AND deleted_at IS NOT NULL
  ORDER BY deleted_at DESC, key
`;

type Reading = { notebookId: string; permissions: NotebookPermissions; locale?: string };

export const list = async (params: Reading): Promise<Result<NoteProperty[]>> => {
  const { context, rule } = params.permissions;
  const allowed = await context.require(rule, params.notebookId, "read", err.forbidden(messages(params.locale).propertyReadForbidden));
  if (!allowed.ok) return allowed;
  return ok([...(await select(authorizedId(allowed.data, rule, "read")))]);
};

/** For a caller that has checked the right to read this notebook itself, such as an export or a page that is being drawn. */
export const listUnchecked = async (notebookId: string, tx?: TransactionSQL): Promise<NoteProperty[]> => [
  ...(await select(notebookId, tx)),
];

export type PropertyUsage = {
  /** Notes with a value in this property. */
  notes: number;
  /** Notes whose value does not fit the kind that was asked about. */
  unfit: number;
};

/**
 * In how many notes a property has a value. Whoever reads a notebook reads all of its notes, so the number tells nothing
 * about a note that the person may not see; only who can change the property needs it. The numbers are those of the saved
 * notes, and an open note is saved a moment after it changed: an editor counts its own note itself and leaves it out here.
 */
export const usage = async (
  params: Reading & { key: string; kind?: ValueKind /** The short ID of a note that is not counted. */; without?: string },
): Promise<Result<PropertyUsage>> => {
  const t = messages(params.locale);
  const { context, rule } = params.permissions;
  const allowed = await context.require(rule, params.notebookId, "write", err.forbidden(t.propertyForbidden));
  if (!allowed.ok) return allowed;
  const notebookId = authorizedId(allowed.data, rule, "write");
  const property = (await select(notebookId)).find(({ key }) => key === params.key);
  if (!property) return fail(err.notFound(t.propertyNotFound));
  const rows = await sql<{ value: string | number | boolean; count: number }[]>`
    SELECT data_properties->${PROPERTY_BLOCK_NAME}->${property.key} AS value, COUNT(*)::int AS count
    FROM notebooks.notes
    WHERE notebook_id = ${notebookId}::uuid AND jsonb_exists(data_properties->${PROPERTY_BLOCK_NAME}, ${property.key})
      AND short_id IS DISTINCT FROM ${params.without ?? null}
    GROUP BY 1
  `;
  const kind = params.kind ?? property.kind;
  const sum = (given: typeof rows) => given.reduce((total, { count }) => total + count, 0);
  return ok({
    notes: sum(rows),
    unfit: sum(rows.filter(({ value }) => readValue(kind, value, { locale: params.locale ?? "en" }) === null)),
  });
};

type Change = { notebookId: string; actor: NotebookActivityIdentity; permissions: NotebookPermissions; locale?: string };

/**
 * One change with its activity and its live hint. Changes of one notebook run one after the other, so two people who
 * create the same name at once get one property and one clear answer.
 */
const write = async <T extends NoteProperty>(
  params: Change & { action: NotebookActivityAction },
  run: (tx: TransactionSQL, notebookId: string, properties: NoteProperty[]) => Promise<Result<{ property: T; changed: boolean }>>,
): Promise<Result<T>> => {
  const { context, rule } = params.permissions;
  const denied = err.forbidden(messages(params.locale).propertyForbidden);
  const allowed = await context.require(rule, params.notebookId, "write", denied);
  if (!allowed.ok) return allowed;
  const target = authorizedId(allowed.data, rule, "write");
  return workspaceTransaction(async (tx): Promise<Result<T>> => {
    // Notes can still be created meanwhile: their reference to the notebook does not wait for this lock.
    await tx`SELECT id FROM notebooks.notebooks WHERE id = ${target}::uuid FOR NO KEY UPDATE`;
    // The right may have been taken away while this waited.
    const current = await params.permissions.forExecutor(tx).require(rule, target, "write", denied);
    if (!current.ok) return current;
    const notebookId = authorizedId(current.data, rule, "write");
    const written = await run(tx, notebookId, [...(await select(notebookId, tx))]);
    if (!written.ok) return written;
    const { property, changed } = written.data;
    if (changed) {
      await record({ notebookId, actor: params.actor, action: params.action, metadata: { key: property.key, name: property.name } }, tx);
      await invalidated({ notebookId, reason: "bulk", scopes: ["properties"] }, tx);
    }
    return ok(property);
  });
};

const freeName = (given: string, others: readonly NoteProperty[], locale?: string): Result<string> => {
  const t = messages(locale);
  const name = propertyName(given);
  if (!name) return fail(err.badInput(t.propertyNameInvalid({ count: PROPERTY_NAME_MAX })));
  return others.some((other) => samePropertyName(other.name, name)) ? fail(err.conflict(t.propertyNameTaken({ name }))) : ok(name);
};

/**
 * The one way to a new property, behind the others. A deleted one with this name comes back with its key and so with the
 * values that the notes kept; its kind is the one that is chosen now. Every other name gets a key that nobody had.
 */
const insert = async (
  tx: TransactionSQL,
  notebookId: string,
  properties: readonly NoteProperty[],
  { name, kind }: { name: string; kind: ValueKind },
): Promise<NoteProperty> => {
  const before = await deleted(notebookId, tx);
  const back = before.find((other) => samePropertyName(other.name, name));
  const property = { key: back?.key ?? propertyKey(name, new Set([...properties, ...before].map(({ key }) => key))), name, kind };
  await tx`
    INSERT INTO notebooks.note_properties (notebook_id, key, name, kind, position)
    SELECT ${notebookId}::uuid, ${property.key}, ${name}, ${kind}, COALESCE(MAX(position) + 1, 0)
    FROM notebooks.note_properties WHERE notebook_id = ${notebookId}::uuid
    ON CONFLICT (notebook_id, key) DO UPDATE
      SET name = EXCLUDED.name, kind = EXCLUDED.kind, position = EXCLUDED.position, deleted_at = NULL
  `;
  return property;
};

/** Adds a property behind the others. Notes that still hold a value of a deleted one with this name show it again. */
export const create = (params: Change & { name: string; kind: ValueKind }): Promise<Result<NoteProperty>> =>
  write({ ...params, action: "property.created" }, async (tx, notebookId, properties) => {
    const name = freeName(params.name, properties, params.locale);
    if (!name.ok) return name;
    if (properties.length >= PROPERTY_LIMIT) return fail(err.conflict(messages(params.locale).propertyLimit({ count: PROPERTY_LIMIT })));
    return ok({ property: await insert(tx, notebookId, properties, { name: name.data, kind: params.kind }), changed: true });
  });

/** Gives a property another name or kind. Its key, and every value in a note, stays. */
export const change = (params: Change & { key: string; name?: string; kind?: ValueKind }): Promise<Result<NoteProperty>> =>
  write({ ...params, action: "property.changed" }, async (tx, notebookId, properties) => {
    const t = messages(params.locale);
    const current = properties.find(({ key }) => key === params.key);
    if (!current) return fail(err.notFound(t.propertyNotFound));
    const others = properties.filter((property) => property !== current);
    const name = params.name === undefined ? ok(current.name) : freeName(params.name, others, params.locale);
    if (!name.ok) return name;
    const property = { ...current, name: name.data, kind: params.kind ?? current.kind };
    const changed = property.name !== current.name || property.kind !== current.kind;
    if (changed)
      await tx`
        UPDATE notebooks.note_properties SET name = ${property.name}, kind = ${property.kind}
        WHERE notebook_id = ${notebookId}::uuid AND key = ${property.key}
      `;
    return ok({ property, changed });
  });

/** Takes a property away. The values stay in the notes, and its row keeps their key for the day when its name comes back. */
export const remove = (params: Change & { key: string }): Promise<Result<NoteProperty>> =>
  write({ ...params, action: "property.deleted" }, async (tx, notebookId, properties) => {
    const property = properties.find(({ key }) => key === params.key);
    if (!property) return fail(err.notFound(messages(params.locale).propertyNotFound));
    await tx`
      UPDATE notebooks.note_properties SET deleted_at = clock_timestamp()
      WHERE notebook_id = ${notebookId}::uuid AND key = ${property.key}
    `;
    return ok({ property, changed: true });
  });

/**
 * Edits of a note with the key and the stored value of each property that they set; a property can be named by its key
 * or its name. The caller has checked the right to write in this notebook.
 */
export const resolveEdits = async (params: {
  notebookId: string;
  operations: readonly NoteEditOperation[];
  locale?: string;
}): Promise<Result<NoteEditOperation[]>> => {
  if (!params.operations.some(({ kind }) => kind === "set-property")) return ok([...params.operations]);
  const t = messages(params.locale);
  const kinds = propertyMessages.resolve(params.locale ? [params.locale] : []).t;
  const properties = await listUnchecked(params.notebookId);
  const resolved: NoteEditOperation[] = [];
  for (const operation of params.operations) {
    if (operation.kind !== "set-property") {
      resolved.push(operation);
      continue;
    }
    const edit = propertyEdit(properties, operation, params.locale ?? "en");
    if ("refused" in edit)
      return edit.refused === "unknown"
        ? fail(err.notFound(t.propertyNotFound))
        : fail(err.badInput(t.propertyValueInvalid({ name: edit.property.name, kind: kinds[edit.property.kind] })));
    resolved.push({ kind: "set-property", property: edit.property.key, value: edit.value });
  }
  return ok(resolved);
};

/**
 * The text of a note that comes into another notebook. A value goes to the property with the same name and kind there, or
 * to a new one. It runs in the transaction that creates the note, whose caller has checked the right to write there.
 */
export const adopt = async (
  tx: TransactionSQL,
  params: { contentMd: string; from: string; to: string; actor: NotebookActivityIdentity },
): Promise<string> => {
  const { contentMd, from, to, actor } = params;
  const values = readProperties(contentMd);
  if (values.length === 0 || from === to) return contentMd;
  await tx`SELECT id FROM notebooks.notebooks WHERE id = ${to}::uuid FOR NO KEY UPDATE`;
  const source = await select(from, tx);
  const target = [...(await select(to, tx))];
  const gone = await deleted(to, tx);
  const created: NoteProperty[] = [];
  let text = noteBody(contentMd);
  for (const { key, value } of values) {
    const property = source.find((candidate) => candidate.key === key);
    let adopted = property && target.find((other) => other.kind === property.kind && samePropertyName(other.name, property.name));
    if (property && !adopted && target.length < PROPERTY_LIMIT) {
      // The name stands for another kind here, so the new one is told apart.
      let name = property.name;
      for (let count = 2; target.some((other) => samePropertyName(other.name, name)); count++)
        name = `${Array.from(property.name)
          .slice(0, PROPERTY_NAME_MAX - 4)
          .join("")} ${count}`;
      adopted = await insert(tx, to, target, { name, kind: property.kind });
      target.push(adopted);
      created.push(adopted);
    }
    // A value that belongs to no property keeps its own key, and never becomes the value of another one here.
    const taken = new Set([...[...target, ...gone].map((other) => other.key), ...readProperties(text).map((other) => other.key)]);
    text = applyTextChanges(text, changeProperty(text, adopted?.key ?? propertyKey(key, taken), writtenValue(value)));
  }
  for (const { key, name } of created) await record({ notebookId: to, actor, action: "property.created", metadata: { key, name } }, tx);
  if (created.length > 0) await invalidated({ notebookId: to, reason: "bulk", scopes: ["properties"] }, tx);
  return text;
};
