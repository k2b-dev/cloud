import { sql } from "@k2b/cloud";
import { type Authorized, authorizedId } from "@k2b/cloud/server";
import type { NamedDataProperties } from "@k2b/editor/markdown";
import { PROPERTY_BLOCK_NAME, type PropertyValue, readProperties } from "@k2b/editor/markdown/lib/property-block";
import { type DateContext, err, fail, ok, type Result } from "@k2b/stdlib";
import { DATABASE_ROWS_MAX, type DatabasePage, type DatabaseRow } from "../lib/database-block";
import { NOTE_EDIT_CHANGED, type NoteEditOperation, noteContentHash } from "../lib/note-edit";
import { deriveNoteTitle } from "../lib/note-title";
import type { NotebookPermissions } from "../permissions";
import type { NotebookActivityIdentity } from "./activity";
import { notebookServiceMessages } from "./messages";
import { listUnchecked } from "./note-property-definitions";
import { scopeCondition } from "./note-query";
import * as notes from "./notes";

// ==========================
// The rows of a database. Whoever reads a notebook reads all of its notes, so one check of the notebook covers every row
// and every number here; each change goes the way of a change in the note itself.
// ==========================

const messages = (locale?: string) => notebookServiceMessages.resolve(locale ? [locale] : []).t;

const missing = (message: string) => ({ code: "NOT_FOUND" as const, message, status: 404 as const });

/**
 * Which notes a database shows: those below one note, at any depth. Only `shownNotes` reads it, so another choice is
 * another member here and nothing else. Which columns show is never part of it.
 */
export type DatabaseNotes = { below: string };

const shownNotes = (notebookId: string, { below }: DatabaseNotes) =>
  sql`n.notebook_id = ${notebookId}::uuid AND ${scopeCondition({ notebookId, noteId: below, scope: "descendants" })}`;

type DbRow = { short_id: string; title: string; icon: string | null; locked: boolean; values: NamedDataProperties[string] | null };

const valuesOf = (values: DbRow["values"]): PropertyValue[] =>
  Object.entries(values ?? {}).map(([key, value]) => ({ key, value: Array.isArray(value) ? value.join(", ") : value }));

const toRow = (row: DbRow): DatabaseRow => ({
  id: row.short_id,
  title: row.title,
  icon: row.icon,
  locked: row.locked,
  values: valuesOf(row.values),
});

type Part = { notes: DatabaseNotes; offset?: number; limit?: number };

/** For a caller that has checked the right to read this notebook. `notes.below` is a note of it. */
export const readUnchecked = async (
  notebookId: string,
  { notes: shown, offset = 0, limit = DATABASE_ROWS_MAX }: Part,
): Promise<DatabasePage> => {
  const from = Math.max(0, Math.trunc(offset));
  // New notes come last, and no change of a note moves its row.
  const [rows, [counted], [parent], properties] = await Promise.all([
    sql<DbRow[]>`
      SELECT n.short_id, n.title, n.icon, n.locked_at IS NOT NULL AS locked, n.data_properties->${PROPERTY_BLOCK_NAME} AS values
      FROM notebooks.notes n
      WHERE ${shownNotes(notebookId, shown)}
      ORDER BY n.created_at, n.id
      LIMIT ${Math.min(DATABASE_ROWS_MAX, Math.max(1, Math.trunc(limit)))} OFFSET ${from}
    `,
    sql<{ total: number }[]>`SELECT COUNT(*)::int AS total FROM notebooks.notes n WHERE ${shownNotes(notebookId, shown)}`,
    sql<{ title: string }[]>`SELECT title FROM notebooks.notes WHERE id = ${shown.below}::uuid AND notebook_id = ${notebookId}::uuid`,
    listUnchecked(notebookId),
  ]);
  return { title: parent?.title ?? "", properties, rows: rows.map(toRow), total: counted?.total ?? 0, offset: from };
};

type Asking = { notebookId: string; permissions: NotebookPermissions; locale?: string };

/** The note must belong to the notebook; the answer for any other is the one for a note that does not exist. */
const noteIn = async (notebookId: string, shortId: string, locale?: string): Promise<Result<notes.Note>> => {
  const note = await notes.getByShortId({ shortId });
  return note && note.notebookId === notebookId ? ok(note) : fail(missing(messages(locale).noteNotFoundPlain));
};

export const read = async (params: Asking & { noteShortId: string; offset?: number; limit?: number }): Promise<Result<DatabasePage>> => {
  const { context, rule } = params.permissions;
  const t = messages(params.locale);
  const allowed: Result<Authorized<NotebookPermissions["rule"], "read">> = await context.require(
    rule,
    params.notebookId,
    "read",
    err.forbidden(t.databaseReadForbidden),
  );
  if (!allowed.ok) return allowed;
  const notebookId = authorizedId(allowed.data, rule, "read");
  const note = await noteIn(notebookId, params.noteShortId, params.locale);
  if (!note.ok) return note;
  return ok(await readUnchecked(notebookId, { notes: { below: note.data.id }, offset: params.offset, limit: params.limit }));
};

type Writing = Asking & { actor: NotebookActivityIdentity };

/** A note directly below the one that holds the database. `hash` is that of its text, for `takeBack`. */
export const createRow = async (
  params: Writing & { noteShortId: string; creatorId: string | null; dateConfig?: DateContext },
): Promise<Result<{ row: DatabaseRow; hash: string }>> => {
  const { context, rule } = params.permissions;
  const t = messages(params.locale);
  const allowed = await context.require(rule, params.notebookId, "write", err.forbidden(t.databaseWriteForbidden));
  if (!allowed.ok) return allowed;
  const notebookId = authorizedId(allowed.data, rule, "write");
  const parent = await noteIn(notebookId, params.noteShortId, params.locale);
  if (!parent.ok) return parent;
  const created = await notes.create({
    data: { notebookId, parentId: parent.data.id },
    creatorId: params.creatorId,
    actor: params.actor,
    dateConfig: params.dateConfig,
    locale: params.locale,
  });
  if (!created.ok) return fail({ code: "INTERNAL", message: t.failedCreateNote, status: created.status });
  const text = (await notes.getWithContent({ id: created.data.id }))?.contentMd ?? "";
  const { shortId, title, icon, lockedAt } = created.data;
  return ok({
    row: { id: shortId, title, icon: icon ?? null, locked: lockedAt !== null, values: readProperties(text) },
    hash: noteContentHash(text),
  });
};

/** What a cell writes. `if…` holds what must still stand there, so that undo never takes back another person's change. */
export type DatabaseChange = { property: string; written: string; ifWritten?: string } | { title: string; ifTitle?: string };

/** Changes one row through the live text of its note, as the note's own editor does. Answers with the row after it. */
export const changeRow = async (
  params: Writing & { rowId: string; createdBy: string | null; change: DatabaseChange },
): Promise<Result<DatabaseRow>> => {
  const { context, rule } = params.permissions;
  const t = messages(params.locale);
  const allowed = await context.require(rule, params.notebookId, "write", err.forbidden(t.databaseWriteForbidden));
  if (!allowed.ok) return allowed;
  const notebookId = authorizedId(allowed.data, rule, "write");
  const note = await noteIn(notebookId, params.rowId, params.locale);
  if (!note.ok) return note;
  const { change } = params;
  if ("property" in change && !(await listUnchecked(notebookId)).some(({ key }) => key === change.property))
    return fail(missing(t.propertyNotFound));
  const reasons: Partial<Record<number, string>> = { 403: t.databaseNoteLocked, 404: t.noteNotFoundPlain, 409: t.syncEditFailed };
  const operation: NoteEditOperation =
    "property" in change
      ? { kind: "write-property", property: change.property, written: change.written, ifWritten: change.ifWritten }
      : { kind: "set-title", title: change.title, ifTitle: change.ifTitle };
  const edited = await notes.editContent({
    noteId: note.data.id,
    data: { operations: [operation] },
    createdBy: params.createdBy,
    actor: params.actor,
  });
  if (!edited.ok)
    return fail({
      code: "INTERNAL",
      status: edited.status,
      message: edited.error === NOTE_EDIT_CHANGED ? t.databaseChangedSince : (reasons[edited.status] ?? t.failedUpdateNote),
    });
  const { content, note: saved } = edited.data;
  return ok({
    id: saved.shortId,
    title: deriveNoteTitle(content),
    icon: saved.icon ?? null,
    locked: saved.lockedAt !== null,
    values: readProperties(content),
  });
};

/** Undo of a new row: deletes the note while it is as it was created. Once somebody has written in it, it stays. */
export const takeBack = async (params: Asking & { rowId: string; hash: string }): Promise<Result<void>> => {
  const { context, rule } = params.permissions;
  const t = messages(params.locale);
  const allowed = await context.require(rule, params.notebookId, "write", err.forbidden(t.databaseWriteForbidden));
  if (!allowed.ok) return allowed;
  const notebookId = authorizedId(allowed.data, rule, "write");
  const note = await noteIn(notebookId, params.rowId, params.locale);
  if (!note.ok) return note;
  const current = await notes.getCurrentWithContent({ id: note.data.id });
  if (!current || noteContentHash(current.contentMd) !== params.hash) return fail(err.conflict(t.databaseChangedSince));
  const removed = await notes.remove({
    id: note.data.id,
    notebookId,
    permissions: params.permissions,
    unchanged: current.contentMd ?? "",
  });
  if (removed.ok) return removed;
  if (removed.error.code === notes.NOTE_CHANGED) return fail(err.conflict(t.databaseChangedSince));
  return removed.error.status === 403 ? fail(err.forbidden(t.databaseTakeBackForbidden)) : removed;
};
