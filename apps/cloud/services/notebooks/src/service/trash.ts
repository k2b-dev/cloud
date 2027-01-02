import { sql } from "@k2b/cloud";
import { authorizedId } from "@k2b/cloud/server";
import { logger, toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import { NOTE_DELETE_ADMIN_ONLY } from "../lib/note-delete-permission";
import { isHandOrdered } from "../lib/note-order";
import { NOTE_TRASHED_WITH_PARENT, type RestoredNote, TRASH_DAYS, type TrashEntry, type TrashedNote, type TrashPage } from "../lib/trash";
import type { NotebookActivityIdentity } from "./activity";
import { liveNotes } from "./live-notes";
import { appendPosition, currentNotePolicy, lockTree, type NotePolicyRequest, noteDocuments, placeInLevel, readLevel } from "./notes";
import { invalidated, noteDeleted, workspaceTransaction } from "./workspace-events";

/**
 * The trash of a notebook. Deleting a note marks it and the notes below it; `liveNotes()` leaves them out everywhere.
 * The deleted note is the root of its deletion (`trash_root_id`) and remembers the note it stood below
 * (`trash_parent_id`). It leaves `parent_id` empty meanwhile, so deleting the note above it for good never takes it along.
 */

const log = logger("notebooks:trash");

/** The database's clock decides, so two servers agree on what has expired. Tests pass a fixed time. */
type Clock = { now?: Date };
const clock = (now?: Date) => (now ? sql`${now}::timestamptz` : sql`now()`);
const expiry = (now?: Date) => sql`(${clock(now)} - ${TRASH_DAYS} * interval '1 day')`;
/** In the trash and not expired: an expired note is gone for people, also before the next purge. */
const inTrash = (now?: Date) => sql`n.trashed_at > ${expiry(now)}`;

const adminOnly = () =>
  fail({ code: NOTE_DELETE_ADMIN_ONLY, message: "Deleting notes is reserved for admins in this notebook.", status: 403 as const });

const admit = async ({ notebookId, permissions }: Omit<NotePolicyRequest, "id">) => {
  const admitted = await permissions.context.require(permissions.rule, notebookId, "write");
  return admitted.ok ? authorizedId(admitted.data, permissions.rule, "write") : null;
};

/** Move a note and the notes below it to the trash, inside the notebook admitted by the write proof. */
export const moveToTrash = async ({
  id,
  notebookId,
  permissions,
  actor,
  now,
}: NotePolicyRequest & Clock & { actor: NotebookActivityIdentity }): Promise<Result<{ notes: number }>> => {
  const target = await admit({ notebookId, permissions });
  if (!target) return fail(err.forbidden());
  const moved = await workspaceTransaction(async (tx) => {
    await lockTree(tx, target);
    const policy = await currentNotePolicy(tx, permissions, target);
    if (!policy) return null;
    // The rule is checked in the same statement, so a concurrent settings change cannot slip a delete through.
    const rows = await tx<{ id: string; short_id: string }[]>`
      WITH RECURSIVE branch AS (
        SELECT n.id
        FROM ${liveNotes()} n
        JOIN notebooks.notebooks nb ON nb.id = n.notebook_id
        WHERE n.id = ${id}::uuid AND nb.id = ${policy.notebookId}::uuid
          AND nb.note_delete_permission = ANY(${toPgTextArray(policy.allowedRules)}::text[])
        UNION
        SELECT child.id FROM ${liveNotes()} child JOIN branch ON child.parent_id = branch.id
      )
      UPDATE notebooks.notes n
      SET trashed_at = ${clock(now)},
          trashed_by_kind = ${actor.kind},
          trashed_by_id = ${actor.id}::uuid,
          trash_root_id = ${id}::uuid,
          trash_parent_id = CASE WHEN n.id = ${id}::uuid THEN n.parent_id END,
          parent_id = CASE WHEN n.id = ${id}::uuid THEN NULL ELSE n.parent_id END
      FROM branch WHERE n.id = branch.id
      RETURNING n.id, n.short_id
    `;
    const root = rows.find((row) => row.id === id);
    if (root) {
      await noteDeleted({ notebookId: target, noteId: root.id, shortId: root.short_id }, tx);
      // One hint for the notes below it: whoever has one open checks it again, and live connections to it end.
      if (rows.length > 1) await invalidated({ notebookId: target, reason: "bulk", scopes: ["tree", "permissions"] }, tx);
    }
    return rows.length;
  });
  if (moved === null) return fail(err.forbidden());
  if (moved > 0) return ok({ notes: moved });
  const [exists] = await sql<{ id: string }[]>`
    SELECT n.id FROM ${liveNotes()} n WHERE n.id = ${id}::uuid AND n.notebook_id = ${target}::uuid`;
  return exists ? adminOnly() : fail(err.notFound("Note"));
};

type EntryRow = {
  id: string;
  short_id: string;
  title: string;
  icon: string | null;
  subnotes: number;
  trashed_at: Date;
  deleted_by: string | null;
  expires_at: Date;
};

/** A deletion's columns, from its root `n`. */
const entryColumns = () => sql`n.id, n.short_id, n.title, n.icon, n.trashed_at,
  n.trashed_at + ${TRASH_DAYS} * interval '1 day' AS expires_at,
  (SELECT COUNT(*)::int FROM notebooks.notes below
    WHERE below.trash_root_id = n.id AND below.trashed_at IS NOT NULL AND below.id <> n.id) AS subnotes,
  CASE n.trashed_by_kind
    WHEN 'user' THEN (SELECT COALESCE(NULLIF(u.display_name, ''), u.uid) FROM auth.users u WHERE u.id = n.trashed_by_id)
    WHEN 'service_account' THEN (SELECT account.name FROM auth.service_accounts account WHERE account.id = n.trashed_by_id)
  END AS deleted_by`;

const toEntry = (row: EntryRow): TrashEntry => ({
  id: row.short_id,
  title: row.title,
  icon: row.icon,
  subnotes: row.subnotes,
  deletedAt: row.trashed_at.toISOString(),
  deletedBy: row.deleted_by,
  expiresAt: row.expires_at.toISOString(),
});

/**
 * The notes of a notebook and those in its trash, counted in one statement, because the sidebar shows both. Show
 * `trashed` only to people who may write in the notebook.
 */
export const counts = async ({ notebookId, now }: { notebookId: string } & Clock): Promise<{ notes: number; trashed: number }> => {
  const [row] = await sql<{ notes: number; trashed: number }[]>`
    SELECT COUNT(*) FILTER (WHERE n.trashed_at IS NULL AND NOT n.is_template)::int AS notes, COUNT(*) FILTER (WHERE ${inTrash(now)})::int AS trashed
    FROM notebooks.notes n WHERE n.notebook_id = ${notebookId}::uuid`;
  return row ?? { notes: 0, trashed: 0 };
};

/** The deletions in the trash of a notebook, newest first. Call only for people who may write in it. */
export const list = async ({
  notebookId,
  pagination,
  now,
}: { notebookId: string; pagination: { limit: number; offset: number } } & Clock): Promise<TrashPage> => {
  const [rows, [totals]] = await Promise.all([
    sql<EntryRow[]>`
      SELECT ${entryColumns()} FROM notebooks.notes n
      WHERE n.notebook_id = ${notebookId}::uuid AND ${inTrash(now)} AND n.trash_root_id = n.id
      ORDER BY n.trashed_at DESC, n.id
      LIMIT ${pagination.limit} OFFSET ${pagination.offset}`,
    sql<{ total: number; notes: number }[]>`
      SELECT COUNT(*) FILTER (WHERE n.trash_root_id = n.id)::int AS total, COUNT(*)::int AS notes
      FROM notebooks.notes n WHERE n.notebook_id = ${notebookId}::uuid AND ${inTrash(now)}`,
  ]);
  return { items: rows.map(toEntry), total: totals?.total ?? 0, notes: totals?.notes ?? 0 };
};

/** Whether this public ID names a note in the trash of this notebook. */
export const has = async ({ notebookId, shortId, now }: { notebookId: string; shortId: string } & Clock): Promise<boolean> =>
  (
    await sql`SELECT 1 FROM notebooks.notes n
      WHERE n.short_id = ${shortId} AND n.notebook_id = ${notebookId}::uuid AND ${inTrash(now)}`
  ).length > 0;

/** A note in the trash with its text, including words that were typed last and are not in a snapshot yet. Call only for people who may write in the notebook. */
export const get = async ({
  notebookId,
  shortId,
  now,
}: { notebookId: string; shortId: string } & Clock): Promise<(TrashedNote & { internalId: string }) | null> => {
  const [note] = await sql<{ id: string; short_id: string; title: string; content_md: string | null; trash_root_id: string }[]>`
    SELECT n.id, n.short_id, n.title, n.content_md, n.trash_root_id FROM notebooks.notes n
    WHERE n.short_id = ${shortId} AND n.notebook_id = ${notebookId}::uuid AND ${inTrash(now)}`;
  if (!note) return null;
  const [[entry], children, current] = await Promise.all([
    sql<EntryRow[]>`SELECT ${entryColumns()} FROM notebooks.notes n WHERE n.id = ${note.trash_root_id}::uuid AND ${inTrash(now)}`,
    sql<{ short_id: string; title: string }[]>`
      SELECT n.short_id, n.title FROM notebooks.notes n WHERE n.parent_id = ${note.id}::uuid AND ${inTrash(now)}
      ORDER BY n.position, n.title, n.short_id`,
    noteDocuments.read(note.id),
  ]);
  if (!entry) return null;
  return {
    internalId: note.id,
    id: note.short_id,
    title: note.title,
    contentMd: current?.text ?? note.content_md ?? "",
    entry: toEntry(entry),
    children: children.map((child) => ({ id: child.short_id, title: child.title })),
  };
};

type TrashRequest = Omit<NotePolicyRequest, "id"> & Clock & { shortId: string };
type RootRow = { id: string; short_id: string; title: string; position: number; trash_parent_id: string | null };

/**
 * Run a change to one deletion for somebody who may delete notes here. The rule and the note are read under the
 * notebook's tree lock and the note's row lock, so neither changes until the change has committed.
 */
const changeDeletion = async <T>(
  { shortId, notebookId, permissions, now }: TrashRequest,
  change: (tx: TransactionSQL, root: RootRow, notebookId: string) => Promise<T>,
): Promise<Result<T>> => {
  const target = await admit({ notebookId, permissions });
  if (!target) return fail(err.forbidden());
  return workspaceTransaction(async (tx): Promise<Result<T>> => {
    await lockTree(tx, target);
    const policy = await currentNotePolicy(tx, permissions, target);
    if (!policy) return fail(err.forbidden());
    const [root] = await tx<(RootRow & { allowed: boolean; is_root: boolean })[]>`
      SELECT n.id, n.short_id, n.title, n.position, n.trash_parent_id, n.trash_root_id = n.id AS is_root,
        nb.note_delete_permission = ANY(${toPgTextArray(policy.allowedRules)}::text[]) AS allowed
      FROM notebooks.notes n JOIN notebooks.notebooks nb ON nb.id = n.notebook_id
      WHERE n.short_id = ${shortId} AND nb.id = ${policy.notebookId}::uuid AND ${inTrash(now)}
      FOR NO KEY UPDATE OF n FOR SHARE OF nb`;
    if (!root) return fail(err.notFound("Note"));
    if (!root.allowed) return adminOnly();
    if (!root.is_root)
      return fail({
        code: NOTE_TRASHED_WITH_PARENT,
        message: "This note was deleted with the note above it. Restore or delete that note.",
        status: 409 as const,
      });
    return ok(await change(tx, root, target));
  });
};

/** Put a deleted note and the notes below it back where they stood. */
export const restore = ({ locale, ...request }: TrashRequest & { locale: string }): Promise<Result<RestoredNote>> =>
  changeDeletion(request, async (tx, root, notebookId) => {
    const [parent] = root.trash_parent_id
      ? await tx<{ id: string }[]>`
          SELECT n.id FROM ${liveNotes()} n WHERE n.id = ${root.trash_parent_id}::uuid AND n.notebook_id = ${notebookId}::uuid`
      : [];
    const parentId = parent?.id ?? null;
    const movedToTop = root.trash_parent_id !== null && parentId === null;
    const level = await readLevel(tx, notebookId, parentId);
    const ordered = isHandOrdered(level);
    // A level in title order has no places. In one arranged by hand the note takes its old number; a note without one,
    // or from another level, joins at the end.
    const position =
      level.length > 0 && !ordered
        ? 0
        : movedToTop || (ordered && root.position === 0)
          ? await appendPosition(tx, notebookId, parentId)
          : root.position;
    const restored = await tx<{ id: string }[]>`
      UPDATE notebooks.notes n
      SET trashed_at = NULL, trashed_by_kind = NULL, trashed_by_id = NULL, trash_root_id = NULL, trash_parent_id = NULL,
          parent_id = CASE WHEN n.id = ${root.id}::uuid THEN ${parentId}::uuid ELSE n.parent_id END,
          position = CASE WHEN n.id = ${root.id}::uuid THEN ${position}::int ELSE n.position END,
          -- other applications read the note again
          app_event_pending_since = COALESCE(n.app_event_pending_since, clock_timestamp()),
          app_event_changed_at = clock_timestamp()
      WHERE n.trash_root_id = ${root.id}::uuid
      RETURNING n.id`;
    // Somebody arranged the level meanwhile and another note has the number: the restored note goes before it.
    if (position !== 0 && level.some((note) => note.position === position))
      await placeInLevel(
        tx,
        level,
        { id: root.id, short_id: root.short_id, title: root.title, position },
        { position: level.filter((note) => note.position < position).length },
        locale,
      );
    await invalidated({ notebookId, reason: "bulk", scopes: ["tree", "tags", "references"] }, tx);
    return { id: root.short_id, title: root.title, notes: restored.length, movedToTop };
  });

/** Notes outside the trash never go with a note in it, also when an older server of an update put one below it. */
const detachLiveNotes = (tx: TransactionSQL, ids: string[]) =>
  tx`UPDATE notebooks.notes SET parent_id = NULL WHERE trashed_at IS NULL AND parent_id = ANY(${toPgUuidArray(ids)}::uuid[])`;

/** Delete a note in the trash and the notes below it for good. */
export const deleteForGood = (request: TrashRequest): Promise<Result<{ notes: number }>> =>
  changeDeletion(request, async (tx, root, notebookId) => {
    const rows = await tx<{ id: string }[]>`SELECT id FROM notebooks.notes WHERE trash_root_id = ${root.id}::uuid`;
    await detachLiveNotes(
      tx,
      rows.map((row) => row.id),
    );
    await tx`DELETE FROM notebooks.notes WHERE trash_root_id = ${root.id}::uuid`;
    await noteDeleted({ notebookId, noteId: root.id, shortId: root.short_id }, tx);
    return { notes: rows.length };
  });

const PURGE_STEP = 50;

/**
 * Delete for good what has been in the trash for 30 days: a few notes per transaction, the lowest first, so a stop in
 * between loses nothing and the next run goes on from there. Two servers skip the notes the other one holds.
 */
export const purgeExpired = async ({
  now,
  signal,
  onStep,
}: Clock & { signal?: AbortSignal; onStep?: () => Promise<void> } = {}): Promise<number> => {
  let deleted = 0;
  for (;;) {
    signal?.throwIfAborted();
    const step = await workspaceTransaction(async (tx) => {
      const rows = await tx<{ id: string; short_id: string; notebook_id: string; is_root: boolean }[]>`
        SELECT n.id, n.short_id, n.notebook_id, n.trash_root_id = n.id AS is_root
        FROM notebooks.notes n
        WHERE n.trashed_at <= ${expiry(now)}
          AND NOT EXISTS (SELECT 1 FROM notebooks.notes child WHERE child.parent_id = n.id AND child.trashed_at IS NOT NULL)
        ORDER BY n.trashed_at, n.id LIMIT ${PURGE_STEP}
        FOR UPDATE OF n SKIP LOCKED`;
      if (rows.length === 0) return 0;
      const ids = rows.map((row) => row.id);
      await detachLiveNotes(tx, ids);
      await tx`DELETE FROM notebooks.notes WHERE id = ANY(${toPgUuidArray(ids)}::uuid[])`;
      for (const row of rows)
        if (row.is_root) await noteDeleted({ notebookId: row.notebook_id, noteId: row.id, shortId: row.short_id }, tx);
      return rows.length;
    });
    if (step === 0) break;
    deleted += step;
    await onStep?.();
  }
  if (deleted > 0) log.info("Deleted expired notes from the trash", { notes: deleted });
  return deleted;
};
