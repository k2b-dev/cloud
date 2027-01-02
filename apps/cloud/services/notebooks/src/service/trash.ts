import { sql } from "@k2b/cloud";
import { authorizedId } from "@k2b/cloud/server";
import { logger, toPgTextArray } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import { NOTE_DELETE_ADMIN_ONLY } from "../lib/note-delete-permission";
import { isHandOrdered } from "../lib/note-order";
import { NOTE_TRASHED_WITH_PARENT, type RestoredNote, TRASH_DAYS, type TrashEntry, type TrashedNote, type TrashPage } from "../lib/trash";
import type { NotebookActivityIdentity } from "./activity";
import { clock, expiry, inTrash, liveNotes } from "./live-notes";
import {
  appendPosition,
  checkIsDescendant,
  currentNotePolicy,
  lockTree,
  type NotePolicyRequest,
  noteDocuments,
  placeInLevel,
  readLevel,
} from "./notes";
import { invalidated, noteDeleted, workspaceTransaction } from "./workspace-events";

/**
 * The trash of a notebook. Deleting a note marks it and the notes below it; `liveNotes()` leaves them out everywhere.
 * The deleted note is the root of its deletion (`trash_root_id`) and remembers the note it stood below
 * (`trash_parent_id`). It leaves `parent_id` empty meanwhile, so deleting the note above it for good never takes it along.
 */

const log = logger("notebooks:trash");

type Clock = { now?: Date };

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
    SELECT COUNT(*) FILTER (WHERE n.trashed_at IS NULL)::int AS notes, COUNT(*) FILTER (WHERE ${inTrash(now)})::int AS trashed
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
      SELECT n.short_id, n.title FROM notebooks.notes n
      WHERE n.parent_id = ${note.id}::uuid AND n.trash_root_id = ${note.trash_root_id}::uuid AND ${inTrash(now)}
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

/**
 * During an update an older server still shows a note in the trash as an ordinary one, so somebody can put a note below
 * it there. No tree shows that note, and it would go along when the one above it is deleted for good. It goes to the
 * end of the top level instead. Call under the tree lock.
 */
const liftLiveNotes = async (tx: TransactionSQL, notebookId: string): Promise<void> => {
  const lifted = await tx<{ id: string }[]>`
    UPDATE notebooks.notes n SET parent_id = NULL, position = 0
    FROM notebooks.notes above
    WHERE n.notebook_id = ${notebookId}::uuid AND n.trashed_at IS NULL AND above.id = n.parent_id AND above.trashed_at IS NOT NULL
    RETURNING n.id`;
  for (const note of lifted) {
    const position = await appendPosition(tx, notebookId, null);
    if (position > 0) await tx`UPDATE notebooks.notes SET position = ${position}::int WHERE id = ${note.id}::uuid`;
  }
  if (lifted.length > 0) await invalidated({ notebookId, reason: "bulk", scopes: ["tree"] }, tx);
};

/**
 * An older server can also delete the root of a deletion for good after one of its notes was moved elsewhere. That note
 * would be in no list of the trash: it becomes a deletion of its own, with the notes below it. Call under the tree lock.
 */
const adoptLostNotes = (tx: TransactionSQL, notebookId: string) => tx`
  WITH RECURSIVE lost AS (
    SELECT n.id, n.trash_root_id, n.parent_id FROM notebooks.notes n
    WHERE n.notebook_id = ${notebookId}::uuid AND n.trashed_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM notebooks.notes root WHERE root.id = n.trash_root_id)
  ), branch AS (
    SELECT lost.id, lost.id AS root_id, lost.trash_root_id FROM lost
    WHERE NOT EXISTS (SELECT 1 FROM lost above WHERE above.id = lost.parent_id AND above.trash_root_id = lost.trash_root_id)
    UNION
    SELECT lost.id, branch.root_id, lost.trash_root_id
    FROM lost JOIN branch ON lost.parent_id = branch.id AND lost.trash_root_id = branch.trash_root_id
  )
  UPDATE notebooks.notes n
  SET trash_root_id = branch.root_id,
      trash_parent_id = CASE WHEN n.id = branch.root_id THEN n.parent_id END,
      parent_id = CASE WHEN n.id = branch.root_id THEN NULL ELSE n.parent_id END
  FROM branch WHERE n.id = branch.id`;

/** Put a deleted note and the notes below it back where they stood. */
export const restore = ({ locale, ...request }: TrashRequest & { locale: string }): Promise<Result<RestoredNote>> =>
  changeDeletion(request, async (tx, root, notebookId) => {
    const [parent] = root.trash_parent_id
      ? await tx<{ id: string }[]>`
          SELECT n.id FROM ${liveNotes()} n WHERE n.id = ${root.trash_parent_id}::uuid AND n.notebook_id = ${notebookId}::uuid`
      : [];
    // An older server of an update may have put the old parent below this note: then the note goes to the top level.
    const parentId = parent && !(await checkIsDescendant(root.id, parent.id, tx)) ? parent.id : null;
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
    // One of them may have been put below a note of another deletion meanwhile, where nobody would find it.
    await liftLiveNotes(tx, notebookId);
    await invalidated({ notebookId, reason: "bulk", scopes: ["tree", "tags", "references"] }, tx);
    return { id: root.short_id, title: root.title, notes: restored.length, movedToTop };
  });

/**
 * Delete one deletion for good: the deleted note and everything that went with it, or nothing. Call under the tree lock
 * of its notebook, which restoring takes too. `due` narrows it to what has expired.
 */
const deleteWhole = async (tx: TransactionSQL, notebookId: string, rootId: string, due = sql`TRUE`): Promise<number> => {
  // No other note goes along, neither one outside the trash nor one with a deletion of its own.
  await liftLiveNotes(tx, notebookId);
  await tx`UPDATE notebooks.notes SET parent_id = NULL WHERE trash_root_id <> ${rootId}::uuid
    AND parent_id IN (SELECT n.id FROM notebooks.notes n WHERE n.trash_root_id = ${rootId}::uuid)`;
  const rows = await tx<{ id: string; short_id: string }[]>`
    DELETE FROM notebooks.notes n WHERE n.trash_root_id = ${rootId}::uuid AND ${due} RETURNING n.id, n.short_id`;
  const root = rows.find((row) => row.id === rootId);
  if (root) await noteDeleted({ notebookId, noteId: root.id, shortId: root.short_id }, tx);
  return rows.length;
};

/** Delete a note in the trash and the notes below it for good. */
export const deleteForGood = (request: TrashRequest): Promise<Result<{ notes: number }>> =>
  changeDeletion(request, async (tx, root, notebookId) => ({ notes: await deleteWhole(tx, notebookId, root.id) }));

/** Bring back into view what an older server hid while an update was running, in every notebook that has such a note. */
const repairHiddenNotes = async (signal?: AbortSignal, onStep?: () => Promise<void>): Promise<void> => {
  const notebooks = await sql<{ notebook_id: string }[]>`
    SELECT DISTINCT n.notebook_id FROM notebooks.notes n
    WHERE n.trashed_at IS NOT NULL AND (
      EXISTS (SELECT 1 FROM notebooks.notes below WHERE below.parent_id = n.id AND below.trashed_at IS NULL)
      OR NOT EXISTS (SELECT 1 FROM notebooks.notes root WHERE root.id = n.trash_root_id))`;
  for (const { notebook_id: notebookId } of notebooks) {
    signal?.throwIfAborted();
    await workspaceTransaction(async (tx) => {
      await lockTree(tx, notebookId);
      await adoptLostNotes(tx, notebookId);
      await liftLiveNotes(tx, notebookId);
    });
    await onStep?.();
  }
};

/**
 * Delete for good what has been in the trash for 30 days: one deletion per transaction, so a stop in between loses
 * nothing and the next run goes on from there. Somebody may restore the note at this very moment, or another server may
 * clean up too: whoever gets the lock first decides about the whole deletion, and the other one finds it settled.
 */
export const purgeExpired = async ({
  now,
  signal,
  onStep,
}: Clock & { signal?: AbortSignal; onStep?: () => Promise<void> } = {}): Promise<number> => {
  await repairHiddenNotes(signal, onStep);
  let deleted = 0;
  for (;;) {
    signal?.throwIfAborted();
    const due = sql`n.trashed_at <= ${expiry(now)}`;
    const [next] = await sql<{ notebook_id: string; trash_root_id: string }[]>`
      SELECT n.notebook_id, n.trash_root_id FROM notebooks.notes n WHERE ${due} ORDER BY n.trashed_at, n.id LIMIT 1`;
    if (!next) break;
    deleted += await workspaceTransaction(async (tx) => {
      await lockTree(tx, next.notebook_id);
      return deleteWhole(tx, next.notebook_id, next.trash_root_id, due);
    });
    await onStep?.();
  }
  if (deleted > 0) log.info("Deleted expired notes from the trash", { notes: deleted });
  return deleted;
};
