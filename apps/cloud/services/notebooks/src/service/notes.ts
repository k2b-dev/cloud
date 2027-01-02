import { lazySync, sql } from "@k2b/cloud";
import type { MutationResult, PaginationParams } from "@k2b/cloud/contracts";
import { authorizedId, REQUEST_IDLE_TIMEOUT_MAX_SECONDS } from "@k2b/cloud/server";
import { escapeLikePattern, logger, get as settingsGet, toPgTextArray, toPgUuidArray, trace } from "@k2b/cloud/services";
import {
  planTableAction,
  prepareTableActionFocus,
  SHARED_TEXT_NAME,
  type SharedTextEditResult,
  type SharedTextStoredState,
  sharedTextNodeId,
  TableActionLimitError,
  TableActionRejectedError,
  type TableFocusWitness,
} from "@k2b/cloud/shared-text";
import { moveTableFormulas } from "@k2b/editor/formula-references";
import { type DateContext, dates, err, fail, fromBase64Strict, ok, type Result } from "@k2b/stdlib";
import { ConflictError, RetentionGapError } from "@k2b/sync";
import type { TransactionSQL } from "bun";
import * as Y from "yjs";
import { markNoteUpdated, publishNoteCreated } from "../app-events";
import { coverOf, type NoteCover } from "../lib/note-appearance";
import { NOTE_DELETE_ADMIN_ONLY, NOTE_DELETE_PERMISSIONS, NOTE_LOCK_ADMIN_ONLY } from "../lib/note-delete-permission";
import {
  applyNoteEdits,
  NoteEditError,
  type NoteEditOperation,
  type NoteEditResult,
  noteContentHash,
  summarizeNoteEditBlocks,
} from "../lib/note-edit";
import { compareNoteOrder, sortNoteLevels } from "../lib/note-order";
import { createInitialNoteMarkdown, deriveNoteTitle, hasUsableNoteTitle } from "../lib/note-title";
import { buildNoteTitleTemplateContext, noteTitleTemplateFor, renderNoteTitleTemplate } from "../lib/note-title-template";
import { generateUniqueShortId } from "../lib/short-id";
import {
  encodeTableFocus,
  NOTE_TABLE_ACTION_MAX_LENGTH,
  type NoteTableActionErrorCode,
  type NoteTableActionResponse,
  type NoteTableIntent,
} from "../lib/table-actions";
import type { NotebookPermissions } from "../permissions";
import { buildNotebookVisibleAccessCondition, mayReadAcrossNotebooks } from "./access";
import * as activity from "./activity";
import { dataPropertiesForContent } from "./note-properties";
import { reindexNoteRefsSafe } from "./note-refs";
import { buildTextQuery } from "./search";
import { invalidated, noteCreated, noteDeleted, noteUpdated, workspaceTransaction } from "./workspace-events";
import {
  applyYjsTopicEvent,
  compareStreamCursor,
  createYjsTopic,
  isSharedCursor,
  legacyYjsTopicInfo,
  type MalformedSyncEventError,
  notebooksTextLog,
  parseStreamCursor,
  toBase64,
} from "./yjs-sync";

// ==========================
// Types
// ==========================

export type Note = {
  id: string;
  shortId: string;
  notebookId: string;
  parentId: string | null;
  title: string;
  position: number;
  hasChildren: boolean;
  yjsSnapshotAt: string | null;
  historyIncomplete: boolean;
  contentMd: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  lockedAt: string | null;
  /** The note's symbol (`emoji:…` or `ti:…`, lib/note-appearance.ts), or none. */
  icon?: string | null;
  /** The note's cover; an image whose attachment is gone reads as none. */
  cover?: NoteCover | null;
};

export type NoteWithContent = Note & {
  /** Yjs snapshot as base64 (null if no content yet) */
  yjsSnapshot: string | null;
  yjsRestoreRevision: string;
};

export type NoteTreeNode = Note & {
  children: NoteTreeNode[];
};

export type NoteTreeEntry = Pick<Note, "id" | "shortId" | "parentId" | "title" | "position" | "hasChildren">;

export type CreateNote = {
  notebookId: string;
  parentId?: string;
  position?: number;
  contentMd?: string;
};

export type NotePlacement = { position: number | "first" | "last" } | { before: string } | { after: string };

export type UpdateNote = {
  parentId?: string | null;
  position?: number;
};

export type NoteVersion = {
  id: string;
  noteId: string;
  createdBy: string | null;
  createdAt: string;
  contributors: Array<{
    kind: "user" | "service_account";
    id: string;
    displayName: string;
    avatarHash: string | null;
  }>;
};

export type NoteVersionContributorInput = {
  kind: "user" | "service_account";
  id: string;
  lastContributedAt: Date;
};

export type EditNoteContent = {
  operations: NoteEditOperation[];
  ifUpdatedAt?: string;
  ifContentHash?: string;
  ifBlockHash?: string;
};

export type EditNoteContentResult = NoteEditResult & {
  note: Note;
};

type DbNote = {
  id: string;
  short_id: string;
  notebook_id: string;
  parent_id: string | null;
  title: string;
  position: number;
  yjs_snapshot: Buffer | null;
  yjs_stream_cursor?: string | null;
  yjs_snapshot_at: Date | null;
  yjs_history_incomplete: boolean;
  content_md: string | null;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  has_children?: boolean;
  locked_at: Date | null;
  icon?: string | null;
  cover_kind?: string | null;
  cover_value?: string | null;
};

type DbYjsState = {
  yjs_history_incomplete: boolean;
  yjs_restore_revision: string;
  yjs_snapshot: Buffer | null;
  yjs_stream_cursor: string | null;
  content_md: string | null;
};

type DbNoteVersion = {
  id: string;
  note_id: string;
  created_by: string | null;
  created_at: Date;
  contributors:
    | Array<{
        kind: "user" | "service_account";
        id: string;
        displayName: string;
        avatarHash: string | null;
      }>
    | string;
};

type DbNotebookTitleTemplate = {
  id: string;
  short_id: string;
  name: string;
  default_note_title_template: string;
};

type DbParentTitleContext = {
  id: string;
  short_id: string;
  title: string;
  depth: number;
};

const VERSION_MIN_INTERVAL = "5 minutes";
const log = logger("notebooks:notes");

// ==========================
// Helpers
// ==========================

/**
 * Converts one note row into the base note DTO used by list/get endpoints.
 */
const mapToNote = (row: DbNote): Note => ({
  id: row.id,
  shortId: row.short_id,
  notebookId: row.notebook_id,
  parentId: row.parent_id,
  title: row.title,
  position: row.position,
  hasChildren: row.has_children ?? false,
  yjsSnapshotAt: row.yjs_snapshot_at?.toISOString() ?? null,
  historyIncomplete: row.yjs_history_incomplete,
  contentMd: row.content_md ?? null,
  createdBy: row.created_by,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  lockedAt: row.locked_at?.toISOString() ?? null,
  icon: row.icon ?? null,
  cover: coverOf(row.cover_kind, row.cover_value),
});

/**
 * The note's look beside its other columns (alias `n`), in the statement that reads the note anyway: a cover image whose
 * attachment is gone reads as no cover, so a deleted attachment never leaves a broken band.
 */
export const noteLook = () => sql`n.icon,
  CASE WHEN n.cover_kind = 'image' AND NOT EXISTS (
    SELECT 1 FROM notebooks.attachments cover WHERE cover.notebook_id = n.notebook_id AND cover.short_id = n.cover_value
  ) THEN NULL ELSE n.cover_kind END AS cover_kind,
  n.cover_value`;

/**
 * Extends `mapToNote` by serializing the optional Yjs snapshot buffer as base64.
 */
const mapToNoteWithContent = (row: DbNote & { yjs_restore_revision: string }): NoteWithContent => ({
  ...mapToNote(row),
  yjsSnapshot: row.yjs_snapshot ? row.yjs_snapshot.toString("base64") : null,
  yjsRestoreRevision: row.yjs_restore_revision,
});

const parentExistsInNotebook = async (parentId: string, notebookId: string): Promise<boolean> => {
  const [row] = await sql<{ exists: boolean }[]>`
    SELECT EXISTS(
      SELECT 1
      FROM notebooks.notes
      WHERE id = ${parentId}::uuid
        AND notebook_id = ${notebookId}::uuid
    ) AS exists
  `;
  return row?.exists ?? false;
};

/**
 * Converts one version row into the lightweight note-version DTO for history views.
 */
const mapToNoteVersion = (row: DbNoteVersion): NoteVersion => ({
  id: row.id,
  noteId: row.note_id,
  createdBy: row.created_by,
  createdAt: row.created_at.toISOString(),
  contributors: typeof row.contributors === "string" ? JSON.parse(row.contributors) : row.contributors,
});

/** The installation's zone and language, for callers without a request of their own such as capabilities. */
export const defaultDateConfig = async (): Promise<DateContext> => {
  const [timeZone, locale] = await Promise.all([settingsGet<string>("app.timezone"), settingsGet<string>("app.locale")]);
  return {
    timeZone: dates.normalizeTimeZone(String(timeZone || "").trim(), "UTC"),
    locale: String(locale || "").trim() || "en",
    firstDayOfWeek: 1,
  };
};

const initialContentForNote = async (params: {
  notebookId: string;
  parentId?: string;
  noteShortId: string;
  contentMd?: string;
  dateConfig?: DateContext;
  locale?: string;
}): Promise<string> => {
  if (hasUsableNoteTitle(params.contentMd)) return params.contentMd!;

  const [notebook] = await sql<DbNotebookTitleTemplate[]>`
    SELECT id, short_id, name, default_note_title_template
    FROM notebooks.notebooks
    WHERE id = ${params.notebookId}::uuid
  `;
  if (!notebook) throw new Error("Notebook not found");

  const ancestors = params.parentId
    ? await sql<DbParentTitleContext[]>`
        WITH RECURSIVE chain AS (
          SELECT id, short_id, parent_id, title, 0 AS depth
          FROM notebooks.notes
          WHERE id = ${params.parentId}::uuid
            AND notebook_id = ${params.notebookId}::uuid
          UNION ALL
          SELECT parent.id, parent.short_id, parent.parent_id, parent.title, chain.depth + 1
          FROM notebooks.notes parent
          INNER JOIN chain ON parent.id = chain.parent_id
        )
        SELECT id, short_id, title, depth
        FROM chain
        ORDER BY depth ASC
      `
    : [];
  const parent = ancestors[0];
  const dateConfig = params.dateConfig ?? (await defaultDateConfig());
  const context = buildNoteTitleTemplateContext({
    notebook: { id: notebook.short_id, name: notebook.name },
    note: { id: params.noteShortId, depth: ancestors.length },
    parent: parent
      ? {
          exists: true,
          id: parent.short_id,
          title: parent.title,
          path: [...ancestors]
            .reverse()
            .map((ancestor) => ancestor.title)
            .join(" / "),
        }
      : undefined,
    dateConfig,
  });
  const template = noteTitleTemplateFor(notebook.default_note_title_template, params.locale ?? dateConfig.locale);
  return createInitialNoteMarkdown(renderNoteTitleTemplate(template, context), params.contentMd);
};

/**
 * Changes to a notebook's tree (create, move, reorder, reset, delete) run one at a time. A move
 * touches two levels and a delete a whole subtree, so row locks per level could be taken in
 * opposite orders and deadlock; one lock per notebook leaves nothing to order.
 */
const lockTree = async (tx: TransactionSQL, notebookId: string): Promise<void> => {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('notebooks.note-tree:' || ${notebookId}::text, 0))`;
};

type LevelNote = Pick<DbNote, "id" | "short_id" | "title" | "position">;

const readLevel = (tx: TransactionSQL, notebookId: string, parentId: string | null): Promise<LevelNote[]> =>
  tx<LevelNote[]>`SELECT id, short_id, title, position FROM notebooks.notes
    WHERE notebook_id = ${notebookId}::uuid AND parent_id IS NOT DISTINCT FROM ${parentId}::uuid`;

export const appendPositionQuery = (tx: TransactionSQL, notebookId: string, parentId: string | null) => {
  const parent = parentId === null ? tx`parent_id IS NULL` : tx`parent_id = ${parentId}::uuid`;
  // Nonzero positions mark a hand-ordered level, including legacy negative positions.
  return tx<{ position: number }[]>`
    SELECT CASE WHEN MIN(position) IS NULL OR (MIN(position) = 0 AND MAX(position) = 0)
      THEN 0 ELSE GREATEST(0, MAX(position)) + 1 END::int AS position
    FROM notebooks.notes WHERE notebook_id = ${notebookId}::uuid AND ${parent}
  `;
};

const appendPosition = async (tx: TransactionSQL, notebookId: string, parentId: string | null): Promise<number> =>
  (await appendPositionQuery(tx, notebookId, parentId))[0]!.position;

const placeInLevel = async (
  tx: TransactionSQL,
  siblings: LevelNote[],
  note: LevelNote,
  placement: NotePlacement,
  locale: string,
): Promise<boolean> => {
  const ordered = siblings.map((note) => ({ ...note, shortId: note.short_id })).sort(compareNoteOrder(locale, (note) => note.shortId));
  const index =
    "position" in placement
      ? placement.position === "first"
        ? 0
        : placement.position === "last"
          ? ordered.length
          : Math.min(ordered.length, placement.position)
      : "before" in placement
        ? ordered.findIndex((sibling) => sibling.id === placement.before)
        : ordered.findIndex((sibling) => sibling.id === placement.after) + 1;
  ordered.splice(index, 0, { ...note, shortId: note.short_id });
  const ids = toPgUuidArray(ordered.map((note) => note.id));
  const positions = `{${ordered.map((_, index) => index + 1).join(",")}}`;
  // Unchanged rows keep their version, so their search index and concurrent saves are left alone.
  const changed = await tx<{ id: string }[]>`UPDATE notebooks.notes AS note SET position = ordered.position
    FROM unnest(${ids}::uuid[], ${positions}::int[]) AS ordered(id, position)
    WHERE note.id = ordered.id AND note.position <> ordered.position RETURNING note.id`;
  note.position = index + 1;
  return changed.some((row) => row.id === note.id);
};

const createDocFromState = (state: Uint8Array | null, fallbackContent: string | null | undefined): Y.Doc => {
  const doc = new Y.Doc({ gc: true });
  if (state) {
    Y.applyUpdate(doc, state, "snapshot");
    return doc;
  }
  const content = fallbackContent ?? "";
  if (content.length > 0) doc.getText(SHARED_TEXT_NAME).insert(0, content);
  return doc;
};

// ==========================
// Lock Helpers
// ==========================

/**
 * Check if a note is locked.
 */
export const isLocked = async (params: { id: string }): Promise<boolean> => {
  const [row] = await sql<{ locked_at: Date | null }[]>`
    SELECT locked_at FROM notebooks.notes WHERE id = ${params.id}::uuid
  `;
  return row != null && row.locked_at !== null;
};

type NotePolicyRequest = { id: string; notebookId: string; permissions: NotebookPermissions };

const currentNotePolicy = async (tx: TransactionSQL, permissions: NotebookPermissions, target: string) => {
  const { rule } = permissions;
  const context = permissions.forExecutor(tx);
  const current = await context.require(rule, target, "write");
  if (!current.ok) return null;
  const notebookId = authorizedId(current.data, rule, "write");
  const admin = await context.require(rule, notebookId, "admin");
  return { notebookId, allowedRules: admin.ok ? [...NOTE_DELETE_PERMISSIONS] : ["write"] };
};

/** Permanent locking follows the notebook's deletion policy. */
export const lock = async ({
  id,
  notebookId,
  permissions,
}: NotePolicyRequest): Promise<MutationResult<Note> | { ok: false; error: string; status: 403; code: typeof NOTE_LOCK_ADMIN_ONLY }> => {
  const admitted = await permissions.context.require(permissions.rule, notebookId, "write");
  if (!admitted.ok) return { ok: false, error: "Access denied", status: 403 };
  const target = authorizedId(admitted.data, permissions.rule, "write");
  const existing = await get({ id });
  if (!existing || existing.notebookId !== target) {
    return { ok: false, error: "Note not found", status: 404 };
  }

  if (existing.lockedAt) {
    return { ok: false, error: "Note is already locked", status: 400 };
  }

  // The rule is checked in the same statement, so a concurrent settings change cannot slip a lock through.
  const row = await workspaceTransaction(async (tx) => {
    const policy = await currentNotePolicy(tx, permissions, target);
    if (!policy) return null;
    const [row] = await tx<DbNote[]>`
    UPDATE notebooks.notes n
    SET locked_at = now(), updated_at = now()
    FROM notebooks.notebooks nb
    WHERE n.id = ${id}::uuid
      AND n.locked_at IS NULL
      AND nb.id = n.notebook_id AND nb.id = ${policy.notebookId}::uuid
      AND nb.note_delete_permission = ANY(${toPgTextArray(policy.allowedRules)}::text[])
    RETURNING n.id, n.short_id, n.notebook_id, n.parent_id, n.title, n.position,
              n.yjs_history_incomplete, n.yjs_snapshot_at, n.content_md, n.created_by, n.created_at, n.updated_at, n.locked_at, n.icon, n.cover_kind, n.cover_value
  `;
    if (row) {
      await markNoteUpdated(tx, row.id);
      await noteUpdated(mapToNote({ ...row, has_children: existing.hasChildren }), tx);
    }
    return row;
  });

  if (row === null) return { ok: false, error: "Access denied", status: 403 };
  if (!row) {
    const current = await get({ id });
    if (!current || current.notebookId !== target) return { ok: false, error: "Note not found", status: 404 };
    if (current.lockedAt) return { ok: false, error: "Note is already locked", status: 400 };
    return { ok: false, error: "Locking notes is reserved for admins in this notebook.", status: 403, code: NOTE_LOCK_ADMIN_ONLY };
  }

  const note = mapToNote({ ...row, has_children: existing.hasChildren });
  return {
    ok: true,
    data: note,
  };
};

/** A change of a note's look: an absent field stays, `null` clears it. */
export type NoteAppearanceChange = { icon?: string | null; cover?: NoteCover | null };

/**
 * Set a note's symbol and cover. A locked note keeps its look, as it keeps its text. A cover image must be an image
 * attachment of the note's notebook; the check runs in the same statement as the write. Open pages learn the change
 * through the note's workspace event, which names it (`appearance`), so they read the note again only then.
 */
export const setAppearance = async (params: { id: string; change: NoteAppearanceChange }): Promise<MutationResult<Note>> => {
  const { icon, cover } = params.change;
  const setsIcon = icon !== undefined;
  const setsCover = cover !== undefined;
  const coverImage = cover?.kind === "image" ? cover.value : null;
  const row = await workspaceTransaction(async (tx) => {
    const [updated] = await tx<DbNote[]>`
      UPDATE notebooks.notes n
      SET icon = CASE WHEN ${setsIcon} THEN ${icon ?? null}::text ELSE n.icon END,
          cover_kind = CASE WHEN ${setsCover} THEN ${cover?.kind ?? null}::text ELSE n.cover_kind END,
          cover_value = CASE WHEN ${setsCover} THEN ${cover?.value ?? null}::text ELSE n.cover_value END
      WHERE n.id = ${params.id}::uuid
        AND n.locked_at IS NULL
        AND (${coverImage}::text IS NULL OR EXISTS (
          SELECT 1 FROM notebooks.attachments a
          WHERE a.notebook_id = n.notebook_id AND a.short_id = ${coverImage}::text AND a.kind = 'image'
        ))
      RETURNING n.id, n.short_id, n.notebook_id, n.parent_id, n.title, n.position,
                n.yjs_history_incomplete, n.yjs_snapshot_at, n.content_md, n.created_by, n.created_at, n.updated_at, n.locked_at,
                n.icon, n.cover_kind, n.cover_value,
                EXISTS(SELECT 1 FROM notebooks.notes c WHERE c.parent_id = n.id) AS has_children
    `;
    if (updated) await noteUpdated({ ...mapToNote(updated), appearance: true }, tx);
    return updated;
  });
  if (row) return { ok: true, data: mapToNote(row) };
  const current = await get({ id: params.id });
  if (!current) return { ok: false, error: "Note not found", status: 404 };
  if (current.lockedAt) return { ok: false, error: "Cannot modify locked note", status: 403 };
  return { ok: false, error: "Cover image not found", status: 400 };
};

// ==========================
// Service
// ==========================

/**
 * Recent notes accessible to a user, joined with their parent notebook's
 * icon. Used by the dashboard widget. Limited to a small N — a peek, not
 * a full list. Same access semantics as `notebooks.list`.
 */
export type RecentNote = {
  id: string;
  shortId: string;
  notebookId: string;
  notebookShortId: string;
  title: string;
  updatedAt: string;
  notebookIcon: string | null;
  notebookName: string;
};

export const recentForUserQuery = (params: { userId: string; limit: number }) => {
  const principalMatch = buildNotebookVisibleAccessCondition({ userId: params.userId });
  return sql<
    {
      id: string;
      short_id: string;
      notebook_id: string;
      notebook_short_id: string;
      title: string;
      updated_at: string;
      notebook_icon: string | null;
      notebook_name: string;
    }[]
  >`
    SELECT
      nt.id, nt.short_id, nt.notebook_id, nt.title, nt.updated_at,
      nb.short_id AS notebook_short_id, nb.icon AS notebook_icon, nb.name AS notebook_name
    FROM notebooks.notebooks nb
    CROSS JOIN LATERAL (
      SELECT n.id, n.short_id, n.notebook_id, n.title, n.updated_at
      FROM notebooks.notes n WHERE n.notebook_id = nb.id
      ORDER BY n.updated_at DESC, n.id ASC LIMIT ${params.limit}
    ) nt
    WHERE EXISTS (
      SELECT 1
      FROM notebooks.notebook_access na
      JOIN auth.access a ON a.id = na.access_id
      WHERE na.notebook_id = nb.id
        AND ${principalMatch}
    )
    ORDER BY nt.updated_at DESC, nt.id ASC
    LIMIT ${params.limit}
  `;
};

export const recentForUser = async (params: Parameters<typeof recentForUserQuery>[0]): Promise<RecentNote[]> => {
  const rows = await recentForUserQuery(params);
  return rows.map((r) => ({
    id: r.id,
    shortId: r.short_id,
    notebookId: r.notebook_id,
    notebookShortId: r.notebook_short_id,
    title: r.title,
    updatedAt: r.updated_at,
    notebookIcon: r.notebook_icon,
    notebookName: r.notebook_name,
  }));
};

/**
 * List all notes in a notebook (flat list with hasChildren flag).
 */
export const list = async (params: { notebookId: string }): Promise<Note[]> => {
  const rows = await sql<DbNote[]>`
    SELECT
      n.id, n.short_id, n.notebook_id, n.parent_id, n.title, n.position,
      n.yjs_history_incomplete, n.yjs_snapshot_at, n.content_md, n.created_by, n.created_at, n.updated_at, n.locked_at, ${noteLook()},
      EXISTS(SELECT 1 FROM notebooks.notes c WHERE c.parent_id = n.id) as has_children
    FROM notebooks.notes n
    WHERE n.notebook_id = ${params.notebookId}::uuid
    ORDER BY n.parent_id NULLS FIRST, n.position, n.title
  `;

  return rows.map(mapToNote);
};

/** Keyset batches for whole-notebook jobs; content-free batches build export link maps. */
export const readBatchQuery = (params: { notebookId: string; after?: string; includeContent?: boolean }) => sql<DbNote[]>`
    WITH page AS MATERIALIZED (
      SELECT n.id, n.short_id, n.notebook_id, n.parent_id, n.title, n.position,
        n.yjs_history_incomplete, n.yjs_snapshot_at,
        ${params.includeContent === false ? sql`NULL::text` : sql`n.content_md`} AS content_md,
        n.created_by, n.created_at, n.updated_at, n.locked_at, ${noteLook()}
      FROM notebooks.notes n
      WHERE n.notebook_id = ${params.notebookId}::uuid
        AND ${params.after ? sql`n.id > ${params.after}::uuid` : sql`true`}
      ORDER BY n.id LIMIT 100
    )
    SELECT page.*, EXISTS(SELECT 1 FROM notebooks.notes c WHERE c.parent_id = page.id) AS has_children
    FROM page ORDER BY page.id
  `;

export const readBatch = async (params: Parameters<typeof readBatchQuery>[0]): Promise<Note[]> =>
  (await readBatchQuery(params)).map(mapToNote);

/**
 * List notes with SQL-side filtering and pagination.
 */
type NoteListParams = {
  notebookId: string;
  query?: string;
  parentId?: string | null;
  pagination?: { limit: number; offset: number };
};

const listCondition = (params: NoteListParams) => {
  const query = params.query?.trim();
  const textCondition = query
    ? // Part of a title matches anywhere in it; the search index finds whole words and word starts in the text.
      sql`(n.title ILIKE ${`%${escapeLikePattern(query)}%`} OR n.search_document @@ ${buildTextQuery(query)})`
    : sql`true`;
  const parentCondition =
    params.parentId === undefined
      ? sql`true`
      : params.parentId === null
        ? sql`n.parent_id IS NULL`
        : sql`n.parent_id = ${params.parentId}::uuid`;
  return sql`n.notebook_id = ${params.notebookId}::uuid AND ${parentCondition} AND ${textCondition}`;
};

export const listPageQuery = (params: NoteListParams) => {
  const query = params.query?.trim();
  // A page is read first and only its rows ask for sub-notes: an `EXISTS` beside the whole match would be planned for
  // every matching row and hash the parent index of the entire table.
  return sql<DbNote[]>`
    WITH page AS MATERIALIZED (
      SELECT n.id, n.short_id, n.notebook_id, n.parent_id, n.title, n.position,
        n.yjs_history_incomplete, n.yjs_snapshot_at, n.content_md, n.created_by, n.created_at, n.updated_at, n.locked_at, ${noteLook()},
        ${query ? sql`CASE WHEN n.title ILIKE ${`%${escapeLikePattern(query)}%`} THEN 0 ELSE 1 END` : sql`0`} AS title_rank
      FROM notebooks.notes n WHERE ${listCondition(params)}
      ORDER BY title_rank, n.position ASC, n.updated_at DESC, n.id DESC
      ${params.pagination ? sql`LIMIT ${params.pagination.limit} OFFSET ${params.pagination.offset}` : sql``}
    )
    SELECT page.*, EXISTS(SELECT 1 FROM notebooks.notes c WHERE c.parent_id = page.id) AS has_children
    FROM page
    ORDER BY page.title_rank, page.position ASC, page.updated_at DESC, page.id DESC
  `;
};

export const listPaged = async (params: NoteListParams): Promise<{ items: Note[]; total: number }> => {
  const rows = await listPageQuery(params);
  const [countRow] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM notebooks.notes n WHERE ${listCondition(params)}
  `;
  return { items: rows.map(mapToNote), total: countRow?.count ?? 0 };
};

/**
 * Build the complete note tree for a notebook.
 */
export const getTree = async (params: { notebookId: string; locale?: string }): Promise<NoteTreeNode[]> => {
  const notes = await list(params);

  const nodeMap = new Map<string, NoteTreeNode>();
  const roots: NoteTreeNode[] = [];

  // Create nodes
  for (const note of notes) {
    nodeMap.set(note.id, { ...note, children: [] });
  }

  // Build tree
  for (const note of notes) {
    const node = nodeMap.get(note.id)!;
    if (note.parentId && nodeMap.has(note.parentId)) {
      nodeMap.get(note.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  return sortNoteLevels(
    roots,
    compareNoteOrder(params.locale ?? "en", (note) => note.shortId),
  );
};

/**
 * Read a stable, lightweight page of the note adjacency index. Unlike
 * `getTree`, this never loads Markdown or constructs recursive objects.
 */
export const listTreePage = async (params: {
  notebookId: string;
  afterId?: string;
  limit: number;
  parentId?: string | null;
}): Promise<NoteTreeEntry[]> => {
  const afterId = params.afterId ?? null;
  const rows = await sql<
    {
      id: string;
      short_id: string;
      parent_id: string | null;
      title: string;
      position: number;
      has_children: boolean;
    }[]
  >`
    SELECT
      n.id,
      n.short_id,
      n.parent_id,
      n.title,
      n.position,
      EXISTS(SELECT 1 FROM notebooks.notes child WHERE child.parent_id = n.id) AS has_children
    FROM notebooks.notes n
    WHERE n.notebook_id = ${params.notebookId}::uuid
      AND (${params.parentId === undefined} OR n.parent_id IS NOT DISTINCT FROM ${params.parentId ?? null}::uuid)
      AND (${afterId}::uuid IS NULL OR n.id > ${afterId}::uuid)
    ORDER BY n.id ASC
    LIMIT ${params.limit}
  `;
  return rows.map((row) => ({
    id: row.id,
    shortId: row.short_id,
    parentId: row.parent_id,
    title: row.title,
    position: row.position,
    hasChildren: row.has_children,
  }));
};

/**
 * Get a note by ID.
 */
export const get = async (params: { id: string }): Promise<Note | null> => {
  const [row] = await sql<DbNote[]>`
    SELECT
      n.id, n.short_id, n.notebook_id, n.parent_id, n.title, n.position,
      n.yjs_history_incomplete, n.yjs_snapshot_at, n.content_md, n.created_by, n.created_at, n.updated_at, n.locked_at, ${noteLook()},
      EXISTS(SELECT 1 FROM notebooks.notes c WHERE c.parent_id = n.id) as has_children
    FROM notebooks.notes n
    WHERE n.id = ${params.id}::uuid
  `;

  return row ? mapToNote(row) : null;
};

/** Resolve the public note identity to its internal UUID-backed model. */
export const getByShortId = async (params: { shortId: string }): Promise<Note | null> => {
  const [row] = await sql<DbNote[]>`
    SELECT
      n.id, n.short_id, n.notebook_id, n.parent_id, n.title, n.position,
      n.yjs_history_incomplete, n.yjs_snapshot_at, n.content_md, n.created_by, n.created_at, n.updated_at, n.locked_at, ${noteLook()},
      EXISTS(SELECT 1 FROM notebooks.notes c WHERE c.parent_id = n.id) as has_children
    FROM notebooks.notes n
    WHERE n.short_id = ${params.shortId}
  `;
  return row ? mapToNote(row) : null;
};

/** Resolve internal note UUIDs for projection at a public app boundary. */
export const resolveIdsToShortIds = async (params: { ids: string[] }): Promise<Map<string, string>> => {
  const ids = [...new Set(params.ids.filter(Boolean))];
  if (ids.length === 0) return new Map();
  const rows = await sql<{ id: string; short_id: string }[]>`
    SELECT id, short_id
    FROM notebooks.notes
    WHERE id = ANY(${toPgUuidArray(ids)}::uuid[])
  `;
  return new Map(rows.map((row) => [row.id, row.short_id]));
};

/** Titles of the notes of one notebook with these public IDs; IDs of other notebooks are left out. */
export const titlesByShortIds = async (params: { notebookId: string; shortIds: string[] }): Promise<Map<string, string>> => {
  const shortIds = [...new Set(params.shortIds.filter(Boolean))];
  if (shortIds.length === 0) return new Map();
  const rows = await sql<{ short_id: string; title: string }[]>`
    SELECT short_id, title
    FROM notebooks.notes
    WHERE notebook_id = ${params.notebookId}::uuid
      AND short_id = ANY(${toPgTextArray(shortIds)}::text[])
  `;
  return new Map(rows.map((row) => [row.short_id, row.title]));
};

/**
 * Notes whose title contains `query`, for a person picking one by name: the exact title first, then titles that
 * start with it, then the rest; without a query the last changed notes. Reads titles only, `limit` at most.
 */
export const findByTitle = async (params: {
  notebookId: string;
  query: string;
  limit: number;
}): Promise<{ notes: Array<{ shortId: string; title: string }>; hasMore: boolean }> => {
  const query = params.query.trim();
  const rows = await sql<{ short_id: string; title: string }[]>`
    SELECT n.short_id, n.title
    FROM notebooks.notes n
    WHERE n.notebook_id = ${params.notebookId}::uuid
      AND (${query === ""} OR n.title ILIKE ${`%${escapeLikePattern(query)}%`})
    ORDER BY
      ${
        query === ""
          ? sql`n.updated_at DESC`
          : sql`CASE WHEN lower(n.title) = lower(${query}) THEN 0 WHEN n.title ILIKE ${`${escapeLikePattern(query)}%`} THEN 1 ELSE 2 END,
                length(n.title), lower(n.title)`
      },
      n.short_id
    LIMIT ${params.limit + 1}
  `;
  return {
    notes: rows.slice(0, params.limit).map((row) => ({ shortId: row.short_id, title: row.title })),
    hasMore: rows.length > params.limit,
  };
};

/**
 * Get a note with its Yjs content.
 */
const getWithContentRow = async (id: string): Promise<(DbNote & { yjs_restore_revision: string }) | null> => {
  const [row] = await sql<(DbNote & { yjs_restore_revision: string })[]>`
    SELECT
      n.id, n.short_id, n.notebook_id, n.parent_id, n.title, n.position,
      n.yjs_snapshot, n.yjs_restore_revision::text, n.yjs_stream_cursor, n.yjs_history_incomplete, n.yjs_snapshot_at,
      n.content_md, n.created_by, n.created_at, n.updated_at, n.locked_at, ${noteLook()},
      EXISTS(SELECT 1 FROM notebooks.notes c WHERE c.parent_id = n.id) as has_children
    FROM notebooks.notes n
    WHERE n.id = ${id}::uuid
  `;

  return row ?? null;
};

export const getWithContent = async (params: { id: string }): Promise<NoteWithContent | null> => {
  const row = await getWithContentRow(params.id);

  return row ? mapToNoteWithContent(row) : null;
};

/**
 * Read a note after replaying every collaborative update published before the
 * returned snapshot marker. This is the authoritative read for consumers that
 * must act on current content rather than the latest persisted snapshot.
 */
export const getCurrentWithContent = async (params: { id: string }): Promise<NoteWithContent | null> => {
  const row = await getWithContentRow(params.id);
  if (!row) return null;
  const current = await noteDocuments.read(params.id);
  if (!current) return null;
  return {
    ...mapToNote(row),
    contentMd: current.text,
    yjsSnapshot: current.state ? toBase64(current.state) : null,
    yjsRestoreRevision: current.restoreRevision,
  };
};

/**
 * Batch-resolve note short-ids to `(noteShortId → notebookShortId)`
 * pairs. Used by the read-mode renderer to build the
 * `noteShortIdToHref` map in one SQL
 * roundtrip — avoids an N+1 lookup per `note://` link in a body.
 *
 * Notes / notebooks the caller can't see (cross-notebook references)
 * are simply omitted; the renderer marks unresolved short-ids as
 * "broken" links so dangling references stay visible.
 */
export const resolveShortIdsToNotebookShortIds = async (params: {
  shortIds: string[];
  userId: string | null;
  serviceAccountId?: string | null;
  boundNotebookId?: string | null;
  bypassAccess?: boolean;
}): Promise<Map<string, { notebookShortId: string; noteShortId: string }>> => {
  if (params.shortIds.length === 0) return new Map();
  if (!(await mayReadAcrossNotebooks(params))) return new Map();
  const arr = toPgTextArray(params.shortIds);
  const principalMatch = buildNotebookVisibleAccessCondition({
    userId: params.userId,
    serviceAccountId: params.serviceAccountId,
  });
  const boundNotebookId = params.boundNotebookId ?? null;
  const rows = params.bypassAccess
    ? await sql<{ note_short_id: string; notebook_short_id: string }[]>`
      SELECT n.short_id AS note_short_id, nb.short_id AS notebook_short_id
      FROM notebooks.notes n
      JOIN notebooks.notebooks nb ON nb.id = n.notebook_id
      WHERE n.short_id = ANY(${arr}::text[])
    `
    : await sql<{ note_short_id: string; notebook_short_id: string }[]>`
      SELECT n.short_id AS note_short_id, nb.short_id AS notebook_short_id
      FROM notebooks.notes n
      JOIN notebooks.notebooks nb ON nb.id = n.notebook_id
      WHERE n.short_id = ANY(${arr}::text[])
        AND EXISTS (
          SELECT 1
          FROM notebooks.notebook_access na
          JOIN auth.access a ON a.id = na.access_id
          WHERE na.notebook_id = n.notebook_id
            AND ${principalMatch}
            AND (${boundNotebookId}::text IS NULL OR n.notebook_id::text = ${boundNotebookId})
        )
    `;
  const map = new Map<string, { notebookShortId: string; noteShortId: string }>();
  for (const r of rows) {
    map.set(r.note_short_id, { notebookShortId: r.notebook_short_id, noteShortId: r.note_short_id });
  }
  return map;
};

/** Resolve the public note identity and include its collaborative content. */
export const getWithContentByShortId = async (params: { shortId: string }): Promise<NoteWithContent | null> => {
  const [row] = await sql<(DbNote & { yjs_restore_revision: string })[]>`
    SELECT
      n.id, n.short_id, n.notebook_id, n.parent_id, n.title, n.position,
      n.yjs_snapshot, n.yjs_restore_revision::text, n.yjs_history_incomplete, n.yjs_snapshot_at, n.content_md, n.created_by, n.created_at, n.updated_at, n.locked_at, ${noteLook()},
      EXISTS(SELECT 1 FROM notebooks.notes c WHERE c.parent_id = n.id) as has_children
    FROM notebooks.notes n
    WHERE n.short_id = ${params.shortId}
  `;
  return row ? mapToNoteWithContent(row) : null;
};

/**
 * Create a new note.
 */
export const create = async (params: {
  data: CreateNote;
  creatorId: string | null;
  actor?: activity.NotebookActivityIdentity;
  dateConfig?: DateContext;
  locale?: string;
  placement?: NotePlacement;
  /** Preserve version Markdown, including empty content, without a title template. */
  exactContent?: boolean;
  /** Notebook creation can seed its first note in the same transaction. */
  tx?: TransactionSQL;
}): Promise<MutationResult<Note>> => {
  const { data, creatorId } = params;

  if (data.parentId && !(await parentExistsInNotebook(data.parentId, data.notebookId))) {
    return { ok: false, error: "Parent note not found in notebook", status: 404 };
  }

  try {
    const shortId = await generateUniqueShortId("note");
    const contentMd = params.exactContent
      ? (data.contentMd ?? "")
      : await initialContentForNote({
          notebookId: data.notebookId,
          parentId: data.parentId,
          noteShortId: shortId,
          contentMd: data.contentMd,
          dateConfig: params.dateConfig,
          locale: params.locale,
        });
    const title = deriveNoteTitle(contentMd);
    const dataProperties = dataPropertiesForContent(contentMd);
    const doc = createDocFromState(null, contentMd);
    const snapshot = Buffer.from(Y.encodeStateAsUpdate(doc));
    doc.destroy();
    const persist = async (tx: TransactionSQL) => {
      await lockTree(tx, data.notebookId);
      const placement = params.placement ?? (data.position === undefined ? undefined : { position: data.position });
      const level = placement ? await readLevel(tx, data.notebookId, data.parentId ?? null) : [];
      const position = await appendPosition(tx, data.notebookId, data.parentId ?? null);
      const [row] = await tx<DbNote[]>`
      INSERT INTO notebooks.notes (
        short_id, notebook_id, parent_id, title, title_projection_version, position,
        yjs_snapshot, yjs_snapshot_at, content_md, data_properties, created_by
      )
      VALUES (
        ${shortId},
        ${data.notebookId}::uuid,
        ${data.parentId ?? null}::uuid,
        ${title},
        1,
        ${position},
        ${snapshot},
        now(),
        ${contentMd},
        ${dataProperties}::jsonb,
        ${creatorId}::uuid
      )
      RETURNING id, short_id, notebook_id, parent_id, title, position,
                yjs_history_incomplete, yjs_snapshot_at, content_md, created_by, created_at, updated_at, locked_at, icon, cover_kind, cover_value
    `;

      if (row && placement) {
        await placeInLevel(tx, level, row, placement, params.locale ?? params.dateConfig?.locale ?? "en");
      }
      if (row) {
        await activity.record(
          {
            notebookId: data.notebookId,
            noteId: row.id,
            actor: params.actor ?? (creatorId ? { kind: "user", id: creatorId } : { kind: "system", id: null }),
            action: "note.created",
          },
          tx,
        );
        await reindexNoteRefsSafe({ noteId: row.id, notebookId: data.notebookId, contentMd }, tx);
        await publishNoteCreated(tx, row);
        await noteCreated(mapToNote({ ...row, has_children: false }), tx);
      }
      return row;
    };
    const row = await (params.tx ? persist(params.tx) : workspaceTransaction(persist));

    if (!row) {
      return { ok: false, error: "Failed to create note", status: 500 };
    }
    const note = mapToNote({ ...row, has_children: false });
    return { ok: true, data: note };
  } catch (e: unknown) {
    const error = e as { code?: string };
    if (error.code === "23503") {
      return {
        ok: false,
        error: "Notebook or parent note not found",
        status: 404,
      };
    }
    throw e;
  }
};

/**
 * Update a note.
 */
export const update = (params: { id: string; data: UpdateNote; locale?: string }): Promise<MutationResult<Note>> =>
  move({
    id: params.id,
    parentId: params.data.parentId,
    placement: params.data.position === undefined ? undefined : { position: params.data.position },
    locale: params.locale ?? "en",
  });

/**
 * Check if a note is a descendant of another note.
 */
const checkIsDescendant = async (ancestorId: string, descendantId: string, tx: TransactionSQL): Promise<boolean> => {
  const [result] = await tx<{ is_descendant: boolean }[]>`
    WITH RECURSIVE ancestors AS (
      SELECT id, parent_id FROM notebooks.notes WHERE id = ${descendantId}::uuid
      UNION ALL
      SELECT n.id, n.parent_id FROM notebooks.notes n
      INNER JOIN ancestors a ON n.id = a.parent_id
    )
    SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = ${ancestorId}::uuid) as is_descendant
  `;
  return result?.is_descendant ?? false;
};

/** Delete a note and its children inside the notebook admitted by the write proof. */
export const remove = async ({ id, notebookId, permissions }: NotePolicyRequest): Promise<Result<void>> => {
  const admitted = await permissions.context.require(permissions.rule, notebookId, "write");
  if (!admitted.ok) return fail(err.forbidden());
  const target = authorizedId(admitted.data, permissions.rule, "write");
  const deleted = await workspaceTransaction(async (tx) => {
    await lockTree(tx, target);
    const policy = await currentNotePolicy(tx, permissions, target);
    if (!policy) return null;
    // The rule is checked in the same statement, so a concurrent settings change cannot slip a delete through.
    const [deleted] = await tx<{ id: string; notebook_id: string; short_id: string }[]>`
      DELETE FROM notebooks.notes n
      USING notebooks.notebooks nb
      WHERE n.id = ${id}::uuid
        AND nb.id = n.notebook_id AND nb.id = ${policy.notebookId}::uuid
        AND nb.note_delete_permission = ANY(${toPgTextArray(policy.allowedRules)}::text[])
      RETURNING n.id, n.notebook_id, n.short_id
    `;
    if (deleted) await noteDeleted({ notebookId: deleted.notebook_id, noteId: deleted.id, shortId: deleted.short_id }, tx);
    return deleted;
  });

  if (deleted === null) return fail(err.forbidden());
  if (!deleted) {
    const [exists] = await sql<{ id: string }[]>`SELECT id FROM notebooks.notes WHERE id = ${id}::uuid AND notebook_id=${target}::uuid`;
    return exists
      ? fail({ code: NOTE_DELETE_ADMIN_ONLY, message: "Deleting notes is reserved for admins in this notebook.", status: 403 })
      : fail(err.notFound("Note"));
  }

  return ok();
};

/**
 * Move a note to a new position.
 */
export const move = async (params: {
  id: string;
  parentId?: string | null;
  placement?: NotePlacement;
  locale: string;
}): Promise<MutationResult<Note>> => {
  const anchorId =
    params.placement &&
    ("before" in params.placement ? params.placement.before : "after" in params.placement ? params.placement.after : undefined);
  if (anchorId === params.id) return { ok: false, error: "The anchor note cannot be the moved note", status: 400 };
  const existing = await get({ id: params.id });
  if (!existing) return { ok: false, error: "Note not found", status: 404 };
  const anchor = anchorId ? await get({ id: anchorId }) : null;
  if (anchorId && (!anchor || anchor.notebookId !== existing.notebookId)) return { ok: false, error: "Anchor note not found", status: 404 };
  const parentId = params.parentId === undefined ? (anchor ? anchor.parentId : existing.parentId) : params.parentId;
  const result = await workspaceTransaction(async (tx): Promise<MutationResult<Note>> => {
    await lockTree(tx, existing.notebookId);
    // The row lock keeps a concurrent lock() from slipping in between the check and the move.
    const [row] = await tx<DbNote[]>`SELECT n.*,
      EXISTS(SELECT 1 FROM notebooks.notes c WHERE c.parent_id = n.id) AS has_children
      FROM notebooks.notes n WHERE n.id = ${params.id}::uuid FOR NO KEY UPDATE OF n`;
    if (!row) return { ok: false, error: "Note not found", status: 404 };
    const level = params.placement ? await readLevel(tx, existing.notebookId, parentId) : [];
    if (anchorId && !level.some((note) => note.id === anchorId)) {
      const [currentAnchor] = await tx<{ notebook_id: string }[]>`SELECT notebook_id FROM notebooks.notes WHERE id = ${anchorId}::uuid`;
      return !currentAnchor || currentAnchor.notebook_id !== row.notebook_id
        ? { ok: false, error: "Anchor note not found", status: 404 }
        : { ok: false, error: "The anchor note is not in the target level", status: 400 };
    }
    const parentChanged = parentId !== row.parent_id;
    // An omitted parent refers to the current level, even after a concurrent move.
    if (params.parentId === undefined && !anchorId && parentChanged) {
      if (!params.placement) return { ok: true, data: mapToNote(row) };
      return { ok: false, error: "Note moved concurrently; retry from its current level", status: 409 };
    }
    if (parentChanged && row.locked_at) return { ok: false, error: "Cannot modify locked note", status: 403 };
    if (parentId !== null) {
      const [parent] = await tx`SELECT id FROM notebooks.notes WHERE id = ${parentId}::uuid AND notebook_id = ${row.notebook_id}::uuid`;
      if (!parent) return { ok: false, error: "Parent note not found in notebook", status: 404 };
      if (parentChanged && (await checkIsDescendant(row.id, parentId, tx)))
        return { ok: false, error: "Cannot move note to be a child of itself", status: 400 };
    }
    if (!parentChanged && !params.placement) return { ok: true, data: mapToNote(row) };
    const siblings = level.filter((note) => note.id !== row.id);
    if (parentChanged) {
      const [updated] = await tx<DbNote[]>`UPDATE notebooks.notes
        SET parent_id = ${parentId}::uuid, position = ${await appendPosition(tx, existing.notebookId, parentId)}, updated_at = now()
        WHERE id = ${row.id}::uuid RETURNING *`;
      Object.assign(row, updated);
    }
    const orderChanged = params.placement ? await placeInLevel(tx, siblings, row, params.placement, params.locale) : false;
    if (parentChanged || orderChanged) await markNoteUpdated(tx, row.id);
    await noteUpdated(mapToNote(row), tx);
    return { ok: true, data: mapToNote(row) };
  });
  return result;
};

export const resetOrder = async (params: { notebookId: string; parentId: string | null }): Promise<Result<void>> => {
  const result = await workspaceTransaction(async (tx) => {
    await lockTree(tx, params.notebookId);
    if (params.parentId) {
      const [parent] =
        await tx`SELECT id FROM notebooks.notes WHERE id = ${params.parentId}::uuid AND notebook_id = ${params.notebookId}::uuid`;
      if (!parent) return fail(err.notFound("Parent note"));
    }
    const changed = await tx<{ id: string }[]>`UPDATE notebooks.notes SET position = 0
      WHERE notebook_id = ${params.notebookId}::uuid AND parent_id IS NOT DISTINCT FROM ${params.parentId}::uuid AND position <> 0
      RETURNING id`;
    if (changed.length > 0) await invalidated({ notebookId: params.notebookId, reason: "bulk", scopes: ["tree"] }, tx);
    return ok(changed.length > 0);
  });
  if (!result.ok) return result;
  return ok();
};

const insertNoteVersion = async (
  tx: TransactionSQL,
  params: {
    noteId: string;
    yjsState: Uint8Array;
    contentMd: string;
    createdBy: string | null;
    contributors: NoteVersionContributorInput[];
    force?: boolean;
    includeActivityContributors?: boolean;
  },
): Promise<string | null> => {
  const { noteId, contentMd, createdBy, contributors } = params;
  const yjsBuffer = Buffer.from(params.yjsState);
  const [insertedVersion] = await tx<{ id: string }[]>`
      WITH latest AS (
        SELECT content_md, created_at
        FROM notebooks.note_versions
        WHERE note_id = ${noteId}::uuid
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      )
      INSERT INTO notebooks.note_versions (note_id, yjs_snapshot, content_md, created_by)
      SELECT ${noteId}::uuid, ${yjsBuffer}, ${contentMd}, ${createdBy}::uuid
      FROM notebooks.notes n
      WHERE n.id = ${noteId}::uuid
        AND (
          NOT EXISTS (SELECT 1 FROM latest)
          OR (
            (SELECT content_md FROM latest) IS DISTINCT FROM ${contentMd}
            AND (${params.force ?? false} OR (SELECT created_at FROM latest) <= now() - ${VERSION_MIN_INTERVAL}::interval)
          )
        )
      RETURNING id
    `;
  if (insertedVersion) {
    if (params.includeActivityContributors !== false)
      await tx`
        INSERT INTO notebooks.note_version_contributors (version_id, actor_kind, actor_id)
        SELECT DISTINCT ${insertedVersion.id}::uuid, event.actor_kind, event.actor_id
        FROM notebooks.activity_events event
        WHERE event.note_id = ${noteId}::uuid
          AND event.action = 'note.edited'
          AND event.actor_kind IN ('user', 'service_account')
          AND event.actor_id IS NOT NULL
          AND event.last_occurred_at > COALESCE(
            (
              SELECT previous.created_at
              FROM notebooks.note_versions previous
              WHERE previous.note_id = ${noteId}::uuid
                AND previous.id <> ${insertedVersion.id}::uuid
              ORDER BY previous.created_at DESC
              LIMIT 1
            ),
            '-infinity'::timestamptz
          )
        ON CONFLICT DO NOTHING
      `;
    for (const contributor of contributors) {
      await tx`
          INSERT INTO notebooks.note_version_contributors (version_id, actor_kind, actor_id)
          VALUES (${insertedVersion.id}::uuid, ${contributor.kind}, ${contributor.id}::uuid)
          ON CONFLICT DO NOTHING
        `;
    }
    // Compact old versions using retention policy:
    // - Keep all versions from last 24 hours
    // - Keep max 1 per hour for days 1-7
    // - Keep max 1 per day for days 7-30
    // - Keep max 1 per week for older
    // - Keep at most 100 ordinary versions; recovery originals are never compacted
    await tx`
        DELETE FROM notebooks.note_versions
        WHERE note_id = ${noteId}::uuid
          AND recovery_original = FALSE
          AND id NOT IN (
            SELECT id FROM (
              -- All versions from last 24 hours
              SELECT id, created_at, 1 as priority
              FROM notebooks.note_versions
              WHERE note_id = ${noteId}::uuid
                AND recovery_original = FALSE
                AND created_at > now() - interval '24 hours'

              UNION ALL

              -- 1 per hour for days 1-7 (newest per hour)
              (SELECT DISTINCT ON (date_trunc('hour', created_at))
                id, created_at, 2 as priority
              FROM notebooks.note_versions
              WHERE note_id = ${noteId}::uuid
                AND recovery_original = FALSE
                AND created_at <= now() - interval '24 hours'
                AND created_at > now() - interval '7 days'
              ORDER BY date_trunc('hour', created_at), created_at DESC)

              UNION ALL

              -- 1 per day for days 7-30 (newest per day)
              (SELECT DISTINCT ON (date_trunc('day', created_at))
                id, created_at, 3 as priority
              FROM notebooks.note_versions
              WHERE note_id = ${noteId}::uuid
                AND recovery_original = FALSE
                AND created_at <= now() - interval '7 days'
                AND created_at > now() - interval '30 days'
              ORDER BY date_trunc('day', created_at), created_at DESC)

              UNION ALL

              -- 1 per week for older than 30 days (newest per week)
              (SELECT DISTINCT ON (date_trunc('week', created_at))
                id, created_at, 4 as priority
              FROM notebooks.note_versions
              WHERE note_id = ${noteId}::uuid
                AND recovery_original = FALSE
                AND created_at <= now() - interval '30 days'
              ORDER BY date_trunc('week', created_at), created_at DESC)
            ) AS kept
            ORDER BY priority, created_at DESC
            LIMIT 100
          )
      `;
  }

  return insertedVersion?.id ?? null;
};

type SaveNoteParams = {
  noteId: string;
  yjsState: Uint8Array;
  contentMd: string;
  createdBy: string | null;
  createVersion?: boolean;
  streamCursor?: string | null;
  /** Revision of the DB snapshot used for replay; a restore invalidates older bases. */
  restoreRevision?: string;
  requestedAt?: number;
  contributors?: NoteVersionContributorInput[];
  /** Recovery preserves bytes but cannot certify missing history. Never cleared implicitly. */
  historyIncomplete?: boolean;
  /** A restore: its version is recorded even inside the interval, credited to this actor, as `note.restored`. */
  restoredBy?: activity.NotebookActivityIdentity;
};

/**
 * Save a note's Yjs state and markdown content, with its version entry when asked (skipped if content_md is
 * unchanged), before activity and workspace events.
 */
export const save = async (params: SaveNoteParams): Promise<MutationResult<{ versionId: string | null }>> => {
  const { noteId, yjsState, contentMd, createdBy, createVersion = false, streamCursor = null, requestedAt } = params;
  const contributors =
    params.contributors ??
    (createdBy ? [{ kind: "user" as const, id: createdBy, lastContributedAt: new Date(requestedAt ?? Date.now()) }] : []);

  const existing = await get({ id: noteId });
  if (!existing) return { ok: false, error: "Note not found", status: 404 };
  if (existing.lockedAt) return { ok: false, error: "Cannot modify locked note", status: 403 };

  const yjsBuffer = Buffer.from(yjsState);
  const title = deriveNoteTitle(contentMd);
  const dataProperties = dataPropertiesForContent(contentMd);

  const parsedCursor = streamCursor ? { seq: createYjsTopic().cursorSequence(streamCursor) } : null;
  const requestedAtSeconds = (requestedAt ?? Date.now()) / 1000;

  // The note and its version commit together.
  const { result, versionId } = await workspaceTransaction(async (tx) => {
    // Take the parent before the note so projection FKs cannot deadlock with
    // notebook deletion cascading down to this note.
    await tx`SELECT id FROM notebooks.notebooks WHERE id = ${existing.notebookId}::uuid FOR KEY SHARE`;
    const [before] = await tx<{ changed: boolean; yjs_history_incomplete: boolean }[]>`
      SELECT content_md IS DISTINCT FROM ${contentMd} AS changed, yjs_history_incomplete FROM notebooks.notes WHERE id = ${noteId}::uuid FOR NO KEY UPDATE`;
    const result = parsedCursor
      ? await tx`
        UPDATE notebooks.notes
        SET yjs_snapshot = ${yjsBuffer},
            yjs_history_incomplete = yjs_history_incomplete OR ${params.historyIncomplete ?? false},
            yjs_stream_cursor = ${streamCursor},
            yjs_stream_seq = ${parsedCursor.seq},
            yjs_snapshot_at = now(),
            content_md = ${contentMd},
            data_properties = ${dataProperties}::jsonb,
            title = ${title},
            title_projection_version = 1,
            updated_at = now()
        WHERE id = ${noteId}::uuid
          AND locked_at IS NULL
          AND yjs_restore_revision = ${params.restoreRevision ?? "0"}::bigint
          AND (
            (yjs_stream_cursor IS NULL AND COALESCE(yjs_snapshot_at, created_at) <= to_timestamp(${requestedAtSeconds}))
            OR (yjs_stream_cursor IS NOT NULL AND yjs_stream_seq < ${parsedCursor.seq})
          )
      `
      : await tx`
        UPDATE notebooks.notes
        SET yjs_snapshot = ${yjsBuffer},
            yjs_history_incomplete = yjs_history_incomplete OR ${params.historyIncomplete ?? false},
            yjs_snapshot_at = now(),
            content_md = ${contentMd},
            data_properties = ${dataProperties}::jsonb,
            title = ${title},
            title_projection_version = 1,
            updated_at = now()
        WHERE id = ${noteId}::uuid
          AND locked_at IS NULL
      `;

    if (result.count > 0) await reindexNoteRefsSafe({ noteId, notebookId: existing.notebookId, contentMd }, tx);
    const versionId =
      result.count > 0 && createVersion
        ? await insertNoteVersion(tx, {
            noteId,
            yjsState,
            contentMd,
            createdBy,
            contributors,
            force: params.restoredBy !== undefined,
            includeActivityContributors: params.restoredBy === undefined,
          })
        : null;
    if (result.count > 0) {
      if (createVersion && !params.restoredBy) {
        for (const contributor of contributors) {
          const bucketStartedAt = new Date(contributor.lastContributedAt);
          bucketStartedAt.setUTCMinutes(0, 0, 0);
          await activity.record(
            {
              notebookId: existing.notebookId,
              noteId,
              noteVersionId: versionId,
              actor: { kind: contributor.kind, id: contributor.id },
              action: "note.edited",
              bucketStartedAt,
              occurredAt: contributor.lastContributedAt,
            },
            tx,
          );
        }
      }

      if (params.restoredBy)
        await activity.record(
          {
            notebookId: existing.notebookId,
            noteId,
            noteVersionId: versionId,
            actor: params.restoredBy,
            action: "note.restored",
          },
          tx,
        );
    }
    if (result.count > 0 && before && (before.changed || (params.historyIncomplete === true && !before.yjs_history_incomplete))) {
      await markNoteUpdated(tx, noteId);
      await noteUpdated({ ...existing, historyIncomplete: before.yjs_history_incomplete || params.historyIncomplete === true }, tx);
    }
    return { result, versionId };
  });

  if (result.count === 0) {
    const [status] = await sql<{ exists: boolean; locked: boolean }[]>`
      SELECT
        EXISTS(SELECT 1 FROM notebooks.notes WHERE id = ${noteId}::uuid) AS exists,
        EXISTS(SELECT 1 FROM notebooks.notes WHERE id = ${noteId}::uuid AND locked_at IS NOT NULL) AS locked
    `;
    if (!status?.exists) {
      return { ok: false, error: "Note not found", status: 404 };
    }
    if (status.locked) {
      return { ok: false, error: "Cannot modify locked note", status: 403 };
    }
    if (streamCursor) {
      const current = await getYjsStateWithCursor({ noteId });
      // Only ACK work already covered by the current snapshot. A restore can
      // invalidate our base while leaving later accepted edits unsnapshotted.
      if (!isSharedCursor(current?.streamCursor) || compareStreamCursor(current.streamCursor, streamCursor) < 0) {
        return { ok: false, error: "Note snapshot changed during replay; retry from its current state", status: 409 };
      }
    }
    if (params.restoredBy) {
      const restoredVersionId = await sql.begin(async (tx) => {
        await tx`SELECT id FROM notebooks.notes WHERE id = ${noteId}::uuid FOR UPDATE`;
        return insertNoteVersion(tx, {
          noteId,
          yjsState,
          contentMd,
          createdBy,
          contributors,
          force: true,
          includeActivityContributors: false,
        });
      });
      await activity.record({
        notebookId: existing.notebookId,
        noteId,
        noteVersionId: restoredVersionId,
        actor: params.restoredBy,
        action: "note.restored",
      });
      return { ok: true, data: { versionId: restoredVersionId } };
    }
    return { ok: true, data: { versionId: null } };
  }

  return { ok: true, data: { versionId } };
};

type NoteTextSaved = MutationResult<{ versionId: string | null }>;

const noteTextFailure = (
  result: Exclude<SharedTextEditResult<NoteTextSaved>, { status: "edited" | "unchanged" }>,
): MutationResult<never> => {
  if (result.status === "notFound") return { ok: false, error: "Note not found", status: 404 };
  const message = result.error instanceof Error ? result.error.message : String(result.error);
  return result.status === "syncFailed"
    ? { ok: false, error: `Failed to synchronize note stream before editing: ${message}`, status: 409 }
    : { ok: false, error: `Failed to persist note edit: ${message}`, status: 500 };
};

class NoteTextAbort extends Error {
  constructor(readonly result: Extract<MutationResult<never>, { ok: false }>) {
    super(result.error);
  }
}

export const editContent = async (params: {
  noteId: string;
  data: EditNoteContent;
  createdBy: string | null;
  actor?: { kind: "user" | "service_account"; id: string };
}): Promise<MutationResult<EditNoteContentResult>> => {
  const existing = await getWithContent({ id: params.noteId });
  if (!existing) return { ok: false, error: "Note not found", status: 404 };
  if (existing.lockedAt) return { ok: false, error: "Cannot modify locked note", status: 403 };
  if (params.data.ifUpdatedAt && params.data.ifUpdatedAt !== existing.updatedAt) {
    return { ok: false, error: `Note updatedAt mismatch. Expected ${params.data.ifUpdatedAt}, got ${existing.updatedAt}.`, status: 409 };
  }

  let editResult!: NoteEditResult;
  let result: SharedTextEditResult<NoteTextSaved>;
  try {
    result = await noteDocuments.edit(
      params.noteId,
      {
        actor: params.actor ?? (params.createdBy ? { kind: "user", id: params.createdBy } : null),
        context: { createdBy: params.createdBy },
      },
      (current) => {
        try {
          editResult = applyNoteEdits(current.text, params.data.operations, {
            ifContentHash: params.data.ifContentHash,
            ifBlockHash: params.data.ifBlockHash,
          });
        } catch (error) {
          if (error instanceof NoteEditError) throw new NoteTextAbort({ ok: false, error: error.message, status: error.status });
          throw error;
        }
        return editResult.changed ? editResult.content : current.text;
      },
    );
  } catch (error) {
    if (error instanceof NoteTextAbort) return error.result;
    throw error;
  }
  if (result.status !== "edited" && result.status !== "unchanged") return noteTextFailure(result);
  if (result.status === "edited" && !result.saved.ok) return result.saved;
  const note = await get({ id: params.noteId });
  if (!note) return { ok: false, error: "Note not found", status: 404 };
  if (result.status === "unchanged") return { ok: true, data: { ...editResult, note } };
  return {
    ok: true,
    data: {
      ...editResult,
      content: result.text,
      afterHash: noteContentHash(result.text),
      blocks: summarizeNoteEditBlocks(result.text),
      note,
    },
  };
};

type NoteTableActionFailure = {
  ok: false;
  error: string;
  status: 403 | 404 | 409 | 413 | 500;
  code: NoteTableActionErrorCode;
  accepted: boolean | null;
  cursor: string | null;
  receipt: NoteTableActionResponse["receipt"];
  focus?: NoteTableActionResponse["focus"];
};

export type NoteTableActionResult = { ok: true; data: NoteTableActionResponse } | NoteTableActionFailure;

const tableActionFailure = (
  code: NoteTableActionErrorCode,
  error: string,
  status: NoteTableActionFailure["status"],
): NoteTableActionFailure => ({ ok: false, error, status, code, accepted: false, cursor: null, receipt: null });

class NoteTableActionAbort extends Error {
  constructor(readonly result: NoteTableActionFailure) {
    super(result.error);
  }
}

/** A replay may resume after the notebook grant has changed. */
export const tableAction = async ({
  notebookId,
  permissions,
  ...params
}: {
  notebookId: string;
  noteId: string;
  permissions: NotebookPermissions;
  intent: NoteTableIntent;
  focus?: TableFocusWitness;
  caret?: { row: number; column: number };
  restoreRevision: string;
  actionId: string;
  createdBy: string | null;
  actor: { kind: "user" | "service_account"; id: string };
  signal?: AbortSignal;
}): Promise<NoteTableActionResult> => {
  const { context, rule } = permissions;
  const admitted = await context.require(rule, notebookId, "write");
  if (!admitted.ok) return tableActionFailure("table_action_access_denied", "Access denied", 403);

  const checkNote = async (replay = false): Promise<NoteTableActionFailure | null> => {
    params.signal?.throwIfAborted();
    const target = authorizedId(admitted.data, rule, "write");
    if (replay && !(await permissions.forExecutor(sql).require(rule, target, "write")).ok)
      return tableActionFailure("table_action_access_denied", "Access denied", 403);
    const note = await get({ id: params.noteId });
    if (!note || note.notebookId !== target) return tableActionFailure("table_action_note_not_found", "Note not found", 404);
    if (note.lockedAt) return tableActionFailure("table_action_locked", "Cannot modify locked note", 403);
    if (note.historyIncomplete)
      return tableActionFailure(
        "table_action_history_incomplete",
        "Note history is incomplete; table action rejected without changing text",
        409,
      );
    return null;
  };
  const blocked = await checkNote();
  if (blocked) return blocked;

  let result: SharedTextEditResult<NoteTextSaved>;
  let focusState: Uint8Array | undefined;
  let focusPlan: ((after: Y.Text) => TableFocusWitness | null) | undefined;
  try {
    if ("receiptCursor" in params.intent) {
      result = await noteDocuments.inverse(params.noteId, {
        actor: params.actor,
        context: { createdBy: params.createdBy },
        signal: params.signal,
        actionId: params.actionId,
        receiptCursor: params.intent.receiptCursor,
        restoreRevision: params.restoreRevision,
        maxLength: NOTE_TABLE_ACTION_MAX_LENGTH,
        moveFormulas: moveTableFormulas,
        validate: async () => {
          const blocked = await checkNote(true);
          if (blocked) throw new NoteTableActionAbort(blocked);
          const stored = await getYjsStateWithCursor({ noteId: params.noteId });
          if (!stored || stored.restoreRevision !== params.restoreRevision)
            throw new NoteTableActionAbort(
              tableActionFailure("table_action_restore_conflict", "Note was restored; table action rejected without changing text", 409),
            );
        },
      });
    } else {
      const intent = params.intent;
      result = await noteDocuments.change(
        params.noteId,
        {
          actor: params.actor,
          context: { createdBy: params.createdBy },
          signal: params.signal,
          maxLength: NOTE_TABLE_ACTION_MAX_LENGTH,
          actionId: params.actionId,
        },
        async (current) => {
          // Replay may have waited while the note was locked, moved, or recovered.
          const blocked = await checkNote(true);
          if (blocked) throw new NoteTableActionAbort(blocked);
          const stored = await getYjsStateWithCursor({ noteId: params.noteId });
          if (!stored) throw new NoteTableActionAbort(tableActionFailure("table_action_note_not_found", "Note not found", 404));
          if (stored.historyIncomplete)
            throw new NoteTableActionAbort(
              tableActionFailure(
                "table_action_history_incomplete",
                "Note history is incomplete; table action rejected without changing text",
                409,
              ),
            );
          if (current.restoreRevision !== params.restoreRevision || stored.restoreRevision !== current.restoreRevision)
            throw new NoteTableActionAbort(
              tableActionFailure("table_action_restore_conflict", "Note was restored; table action rejected without changing text", 409),
            );
          const doc = new Y.Doc();
          try {
            const state = current.state();
            Y.applyUpdate(doc, state);
            if (params.focus) {
              focusState = state;
              focusPlan = prepareTableActionFocus(doc.getText(SHARED_TEXT_NAME), intent, params.focus, params.caret);
            }
            const changes = planTableAction(doc.getText(SHARED_TEXT_NAME), intent, NOTE_TABLE_ACTION_MAX_LENGTH, moveTableFormulas);
            const length = changes.reduce(
              (length, change) => length + change.insert.length - (change.to - change.from),
              current.text.length,
            );
            if (length > NOTE_TABLE_ACTION_MAX_LENGTH)
              throw new NoteTableActionAbort(
                tableActionFailure(
                  "table_action_too_large",
                  "Table action exceeds the 2,097,152 UTF-16 code unit limit; existing text was preserved",
                  413,
                ),
              );
            return changes;
          } finally {
            doc.destroy();
          }
        },
      );
    }
  } catch (error) {
    if (error instanceof NoteTableActionAbort) return error.result;
    if (error instanceof TableActionLimitError || error instanceof RangeError)
      return tableActionFailure(
        "table_action_too_large",
        "Table action exceeds the 2,097,152 UTF-16 code unit limit; existing text was preserved",
        413,
      );
    if (error instanceof TableActionRejectedError) return tableActionFailure(error.code, error.message, 409);
    if (error instanceof ConflictError)
      return tableActionFailure(
        "table_action_conflict",
        "Note changed before publication; table action rejected without changing text",
        409,
      );
    // Cancellation before publication propagates. Other thrown failures can
    // include a lost publish acknowledgement: never claim they were rejected.
    params.signal?.throwIfAborted();
    return {
      ...tableActionFailure(
        "table_action_outcome_unknown",
        "Table action outcome is unknown; synchronize before taking another action",
        500,
      ),
      accepted: null,
    };
  }
  if (result.status === "notFound") return tableActionFailure("table_action_note_not_found", "Note not found", 404);
  if (result.status === "syncFailed") {
    const failure = noteTextFailure(result);
    return tableActionFailure("table_action_sync_failed", failure.ok ? "Failed to synchronize note stream" : failure.error, 409);
  }
  if (result.status === "unchanged") return { ok: true, data: { changed: false, cursor: null, receipt: null } };
  let focus: NoteTableActionResponse["focus"] = null;
  if (focusState && focusPlan && result.receipt) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, focusState);
      Y.applyUpdate(doc, result.receipt.update);
      const target = focusPlan(doc.getText(SHARED_TEXT_NAME));
      focus = target ? encodeTableFocus(target) : null;
    } finally {
      doc.destroy();
    }
  }
  const receipt = result.receipt ? { actionId: result.receipt.actionId, update: toBase64(result.receipt.update) } : null;
  if (result.status === "persistFailed" || !result.saved.ok) {
    const failure = result.status === "persistFailed" ? noteTextFailure(result) : result.saved;
    return {
      ...tableActionFailure("table_action_persist_failed", failure.ok ? "Failed to persist note edit" : failure.error, 500),
      accepted: true,
      cursor: result.cursor,
      receipt,
      focus,
    };
  }
  return { ok: true, data: { changed: true, cursor: result.cursor, receipt, focus } };
};

/** Socket has authenticated actor/write access; canonical admission still fences targets and lineage. */
export const acceptYjsUpdate = (params: {
  snapshot: SharedTextStoredState | null;
  noteId: string;
  actor: { kind: "user" | "service_account"; id: string };
  update: Uint8Array;
  baseCursor: string | null;
  restoreRevision: string;
  originNodeId: string;
  originPeerId: string | null;
  signal?: AbortSignal;
  validate?: () => Promise<boolean>;
}) => noteDocuments.accept(params.noteId, { ...params, maxLength: NOTE_TABLE_ACTION_MAX_LENGTH });

/** Access invalidations read lineage without loading the Yjs blob. */
export const getRoomAccessState = async ({ noteId }: { noteId: string }) => {
  const [row] = await sql<{ id: string; notebookId: string; lockedAt: Date | null; restoreRevision: string }[]>`
    SELECT id, notebook_id AS "notebookId", locked_at AS "lockedAt", yjs_restore_revision::text AS "restoreRevision"
    FROM notebooks.notes WHERE id = ${noteId}::uuid`;
  return row ? { ...row, lockedAt: row.lockedAt?.toISOString() ?? null } : null;
};

/** Get the stored Yjs state for a note. */
export const getYjsStateWithCursor = async (params: {
  noteId: string;
}): Promise<{
  yjsState: Uint8Array | null;
  streamCursor: string | null;
  restoreRevision: string;
  contentMd: string | null;
  historyIncomplete: boolean;
} | null> => {
  const [row] = await sql<DbYjsState[]>`
    SELECT yjs_snapshot, yjs_stream_cursor, content_md, yjs_restore_revision::text, yjs_history_incomplete
    FROM notebooks.notes
    WHERE id = ${params.noteId}::uuid
  `;
  if (!row) return null;
  return {
    yjsState: row.yjs_snapshot ? new Uint8Array(row.yjs_snapshot) : null,
    streamCursor: row.yjs_stream_cursor,
    restoreRevision: row.yjs_restore_revision,
    contentMd: row.content_md,
    historyIncomplete: row.yjs_history_incomplete,
  };
};

/**
 * Serialize authoritative socket delivery with store-only replacement. `deliver`
 * must send synchronously: validation and send share the same row lock, without
 * a network await or a second connection between them.
 */
export const deliverAtRestoreRevision = async (params: {
  noteId: string;
  restoreRevision: string;
  deliver: () => undefined;
}): Promise<"delivered" | "notFound" | "stale"> =>
  sql.begin(async (tx) => {
    const [row] = await tx<{ revision: string }[]>`
      SELECT yjs_restore_revision::text AS revision FROM notebooks.notes
      WHERE id = ${params.noteId}::uuid FOR SHARE
    `;
    if (!row) return "notFound";
    if (row.revision !== params.restoreRevision) return "stale";
    params.deliver();
    return "delivered";
  });

type YjsState = NonNullable<Awaited<ReturnType<typeof getYjsStateWithCursor>>>;

/**
 * Stored Yjs state whose cursor is a watermark on the shared document log.
 *
 * Notes created or last snapshotted before the shared log carry no cursor or
 * a cursor of their retired per-note topic. Such a cursor cannot address the
 * shared log, and replaying the shared log from its start would report a gap
 * as soon as the log's front moved. So the first reader anchors the note: the
 * shared log's head, read BEFORE the note's latest event, becomes its cursor.
 * Every note event at or below that head is applied first; normally there is
 * none, because every writer anchors before publishing. The legacy cursor's
 * sequence is kept in `yjs_legacy_seq`: the retired topic's events up to it
 * are in the snapshot, and the legacy migration republishes the rest.
 */
export const getAnchoredYjsState = async (params: { noteId: string; signal?: AbortSignal }): Promise<YjsState | null> => {
  const { noteId } = params;
  for (let attempt = 0; attempt < 5; attempt++) {
    const stored = await getYjsStateWithCursor({ noteId });
    if (!stored) return null;
    params.signal?.throwIfAborted();
    if (!stored.yjsState) {
      // Persist one common base before a live editor can publish against it.
      // Client 0 matches the platform's fallback reconstruction, including
      // updates already published by server-side writers for a text-only row.
      const doc = new Y.Doc({ gc: true });
      let state: Uint8Array;
      try {
        doc.clientID = 0;
        if (stored.contentMd) doc.getText(SHARED_TEXT_NAME).insert(0, stored.contentMd);
        state = Y.encodeStateAsUpdate(doc);
      } finally {
        doc.destroy();
      }
      await sql`
        UPDATE notebooks.notes SET yjs_snapshot = ${Buffer.from(state)}
        WHERE id = ${noteId}::uuid AND yjs_snapshot IS NULL
          AND yjs_restore_revision = ${stored.restoreRevision}::bigint
          AND yjs_stream_cursor IS NOT DISTINCT FROM ${stored.streamCursor}
          AND content_md IS NOT DISTINCT FROM ${stored.contentMd}
      `;
      // Re-read after a concurrent initialization, save, or restore.
      continue;
    }
    if (isSharedCursor(stored.streamCursor)) return stored;
    const topic = createYjsTopic();
    const head = await topic.head();
    const latest = await topic.latestCursor({ tenantId: noteId });
    const legacySeq = parseStreamCursor(stored.streamCursor)?.seq ?? null;
    let yjsState = stored.yjsState;
    let contentMd = stored.contentMd;
    let watermark = head;
    if (latest) {
      // A writer published without anchoring first. Apply what the log
      // still holds; the stored snapshot covers nothing of the shared log.
      log.warn("Anchoring a note that already has shared-log events", { noteId, latest });
      const doc = createDocFromState(stored.yjsState, stored.contentMd);
      try {
        for await (const event of topic.replay({ tenantId: noteId, until: latest, signal: params.signal })) {
          applyYjsTopicEvent(doc, event, noteId, stored.restoreRevision);
        }
        yjsState = Y.encodeStateAsUpdate(doc);
        contentMd = doc.getText(SHARED_TEXT_NAME).toString();
      } finally {
        doc.destroy();
      }
      if (compareStreamCursor(latest, head) > 0) watermark = latest;
    }
    const seq = topic.cursorSequence(watermark);
    const result = await sql.begin(async (tx) => {
      const [before] = await tx<
        { changed: boolean }[]
      >`SELECT content_md IS DISTINCT FROM ${contentMd} AS changed FROM notebooks.notes WHERE id = ${noteId}::uuid FOR UPDATE`;
      const result = await tx`
      UPDATE notebooks.notes
      SET yjs_stream_cursor = ${watermark},
          yjs_stream_seq = ${seq},
          yjs_legacy_seq = COALESCE(yjs_legacy_seq, ${legacySeq}::bigint),
          yjs_snapshot = ${yjsState ? Buffer.from(yjsState) : null},
          content_md = ${contentMd}
      WHERE id = ${noteId}::uuid
        AND yjs_restore_revision = ${stored.restoreRevision}::bigint
        AND yjs_stream_cursor IS NOT DISTINCT FROM ${stored.streamCursor}
    `;
      if (result.count > 0 && before && before.changed) await markNoteUpdated(tx, noteId);
      return result;
    });
    if (result.count > 0) {
      log.info("Anchored note on the shared Yjs log", { noteId, legacyCursor: stored.streamCursor, cursor: watermark });
    }
    // Lost the race or anchored: the next read returns the current state.
  }
  throw new Error(`Could not anchor note ${noteId} on the shared Yjs log`);
};

type NoteTextContext = { createdBy: string | null; restoredBy?: activity.NotebookActivityIdentity };

export const noteDocuments = notebooksTextLog.withStore<NoteTextSaved, NoteTextContext>({
  load: async (noteId, { signal }) => {
    const stored = await getAnchoredYjsState({ noteId, signal });
    return stored
      ? { state: stored.yjsState, text: stored.contentMd, cursor: stored.streamCursor, restoreRevision: stored.restoreRevision }
      : null;
  },
  save: (noteId, input, context) =>
    save({
      noteId,
      yjsState: input.state,
      contentMd: input.text,
      createdBy: context?.createdBy ?? null,
      createVersion: true,
      streamCursor: input.cursor,
      restoreRevision: input.restoreRevision,
      requestedAt: input.requestedAt,
      contributors: context?.restoredBy
        ? input.actor
          ? [{ ...input.actor, lastContributedAt: new Date(input.requestedAt) }]
          : []
        : input.contributors,
      restoredBy: context?.restoredBy,
    }),
});

/**
 * Advance an idle note's cursor to the shared log's head while the note has
 * no newer events. The log's window is shared by every note: without this, a
 * note untouched for longer than the window would look like it lost history
 * on its next edit. Returns true when the stored cursor moved.
 */
export const advanceYjsWatermark = async (params: {
  noteId: string;
  storedCursor: string;
  head: string;
  latest: string | null;
}): Promise<boolean> => {
  const { noteId, storedCursor, head, latest } = params;
  if (latest && compareStreamCursor(latest, storedCursor) > 0) return false;
  if (compareStreamCursor(head, storedCursor) <= 0) return false;
  const result = await sql`
    UPDATE notebooks.notes
    SET yjs_stream_cursor = ${head}, yjs_stream_seq = ${createYjsTopic().cursorSequence(head)}
    WHERE id = ${noteId}::uuid AND yjs_stream_cursor = ${storedCursor}
  `;
  return result.count > 0;
};

/**
 * Recover every decodable retained update without discarding unresolved Yjs
 * dependencies. The saved binary includes pending structs and deletes, so a
 * later full-state update can fill a missing dependency. Missing/invalid history
 * remains an explicit error; recovery never claims that lost bytes were restored.
 */
export const adoptSnapshotAtHead = async (params: {
  noteId: string;
  cause: RetentionGapError | MalformedSyncEventError;
  signal?: AbortSignal;
}): Promise<{ cursor: string } | null> => {
  const { noteId, cause } = params;
  const stored = await getAnchoredYjsState({ noteId, signal: params.signal });
  if (!stored) return null;
  const topic = createYjsTopic();
  const head = await topic.head();
  const startedAt = new Date();
  const doc = createDocFromState(stored.yjsState, stored.contentMd);
  const originalState = Buffer.from(stored.yjsState ?? Y.encodeStateAsUpdate(doc));
  let result: MutationResult<{ versionId: string | null }>;
  let recoveredUpdates = 0;
  let malformedUpdates = 0;
  let historyGaps = 0;
  try {
    ({ recoveredUpdates, malformedUpdates, historyGaps } = await notebooksTextLog.recover({
      docId: noteId,
      after: stored.streamCursor,
      until: head,
      doc,
      restoreRevision: stored.restoreRevision,
      signal: params.signal,
    }));
    params.signal?.throwIfAborted();
    // Keep the exact pre-recovery binary accessible in version history, even
    // when ordinary versions are later compacted. Reuse an unchanged original.
    await sql`
      INSERT INTO notebooks.note_versions (note_id, yjs_snapshot, content_md, recovery_original)
      SELECT id, ${originalState}, ${stored.contentMd}, TRUE
      FROM notebooks.notes
      WHERE id = ${noteId}::uuid
        AND yjs_restore_revision = ${stored.restoreRevision}::bigint
        AND NOT EXISTS (
          SELECT 1 FROM notebooks.note_versions
          WHERE note_id = ${noteId}::uuid AND recovery_original = TRUE
            AND yjs_snapshot = ${originalState}
        )
    `;
    result = await save({
      noteId,
      yjsState: Y.encodeStateAsUpdate(doc),
      contentMd: doc.getText(SHARED_TEXT_NAME).toString(),
      createdBy: null,
      streamCursor: head,
      restoreRevision: stored.restoreRevision,
      requestedAt: startedAt.getTime(),
      createVersion: true,
      historyIncomplete: true,
    });
  } finally {
    doc.destroy();
  }
  const loss =
    cause instanceof RetentionGapError
      ? {
          name: "Notebook Yjs history gap",
          source: "notebooks:yjs-history-gap",
          log: "Yjs history gap: retained updates recovered; unavailable history remains missing",
          statusMessage: "Retained document history no longer covers the stored snapshot; updates were lost",
          detail: { firstRetainedCursor: cause.firstAvailable },
        }
      : {
          name: "Notebook Yjs malformed history",
          source: "notebooks:yjs-malformed-history",
          log: "Yjs malformed history: decodable updates recovered; malformed retained payloads skipped",
          statusMessage: "A retained document update cannot be decoded; valid updates and pending dependencies were preserved",
          detail: { malformedCursor: cause.cursor },
        };
  const detail = {
    noteId,
    storedCursor: stored.streamCursor,
    ...loss.detail,
    headCursor: head,
    recoveredUpdates,
    malformedUpdates,
    historyGaps,
    outcome: result.ok ? "adopted" : `rejected: ${result.error}`,
  };
  log.error(loss.log, detail);
  // The stored row is already re-anchored; a failing trace write must not undo that outcome.
  await trace
    .complete({
      name: loss.name,
      source: loss.source,
      appId: "notebooks",
      category: "sync",
      kind: "internal",
      startedAt,
      endedAt: new Date(),
      status: "error",
      statusMessage: loss.statusMessage,
      attributes: { "cloud.notebooks.note_id": noteId },
      summary: detail,
    })
    .catch((error: unknown) => {
      log.warn("Could not record the Yjs history loss trace", { noteId, error });
    });
  if (!result.ok && result.status !== 404 && result.status !== 403) throw new Error(result.error);
  return result.ok ? { cursor: head } : null;
};

/** Scan stable IDs in bounded pages, including first edits whose snapshot enqueue failed. */
export const listSnapshotCursors = async (params: {
  limit: number;
  after?: string;
}): Promise<Array<{ noteId: string; streamCursor: string | null }>> => {
  const rows = await sql<{ id: string; yjs_stream_cursor: string | null }[]>`
    SELECT id, yjs_stream_cursor
    FROM notebooks.notes
    WHERE locked_at IS NULL
      AND (${params.after ?? null}::uuid IS NULL OR id > ${params.after ?? null}::uuid)
    ORDER BY id ASC
    LIMIT ${params.limit}
  `;
  return rows.map((row) => ({ noteId: row.id, streamCursor: row.yjs_stream_cursor }));
};

/** The people of a version, as JSON, for a query that names the version `version`. */
const versionContributors = () => sql`
  COALESCE(
    (
      SELECT jsonb_agg(
        jsonb_build_object(
          'kind', contributor.actor_kind,
          'id', contributor.actor_id,
          'displayName', COALESCE(
            NULLIF(actor_user.display_name, ''),
            actor_user.uid,
            actor_service.name,
            CASE contributor.actor_kind WHEN 'user' THEN 'Former user' ELSE 'Former service account' END
          ),
          'avatarHash', actor_user.avatar_hash
        ) ORDER BY contributor.actor_kind, contributor.actor_id
      )
      FROM notebooks.note_version_contributors contributor
      LEFT JOIN auth.users actor_user ON contributor.actor_kind = 'user' AND actor_user.id = contributor.actor_id
      LEFT JOIN auth.service_accounts actor_service
        ON contributor.actor_kind = 'service_account' AND actor_service.id = contributor.actor_id
      WHERE contributor.version_id = version.id
    ),
    '[]'::jsonb
  )`;

/**
 * List versions of a note with pagination.
 */
export const listVersions = async (params: {
  noteId: string;
  pagination: PaginationParams;
}): Promise<{ versions: NoteVersion[]; total: number }> => {
  const { noteId, pagination } = params;
  const { offset, perPage } = pagination;

  const [countRow] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int as count
    FROM notebooks.note_versions
    WHERE note_id = ${noteId}::uuid
  `;

  const rows = await sql<DbNoteVersion[]>`
    SELECT version.id, version.note_id, version.created_by, version.created_at, ${versionContributors()} AS contributors
    FROM notebooks.note_versions version
    WHERE version.note_id = ${noteId}::uuid
    ORDER BY version.created_at DESC, version.id DESC
    LIMIT ${perPage} OFFSET ${offset}
  `;

  return {
    versions: rows.map(mapToNoteVersion),
    total: countRow?.count ?? 0,
  };
};

const VERSION_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Get a specific version's snapshot. Scoped by `noteId` so a versionId leaked
 * from another note can't be fetched through any caller-readable note.
 */
export const getVersionSnapshot = async (params: { noteId: string; versionId: string }): Promise<Uint8Array | null> => {
  if (!VERSION_ID_REGEX.test(params.versionId)) return null;
  const [row] = await sql<{ yjs_snapshot: Buffer }[]>`
    SELECT yjs_snapshot FROM notebooks.note_versions
    WHERE id = ${params.versionId}::uuid AND note_id = ${params.noteId}::uuid
  `;

  return row ? new Uint8Array(row.yjs_snapshot) : null;
};

/**
 * Restore a note from a Yjs snapshot (base64).
 * Intended for restoring into a newly created empty note.
 */
export const restoreFromSnapshot = async (params: {
  noteId: string;
  yjsSnapshot: string; // base64
  createdBy: string | null;
  signal?: AbortSignal;
}): Promise<MutationResult<Note>> => {
  const { noteId, yjsSnapshot, createdBy } = params;
  // Replay under the row lock has a fixed head and the platform's maximum
  // request budget, even for callers without a request cancellation signal.
  const deadline = AbortSignal.timeout(REQUEST_IDLE_TIMEOUT_MAX_SECONDS * 1_000);
  const signal = params.signal ? AbortSignal.any([params.signal, deadline]) : deadline;

  const existing = await getWithContent({ id: noteId });
  if (!existing) {
    return { ok: false, error: "Note not found", status: 404 };
  }

  // Check if note is locked
  if (existing.lockedAt) {
    return { ok: false, error: "Cannot restore locked note", status: 403 };
  }

  // Decode new snapshot and extract markdown for note row + version history.
  let snapshotBuffer: Buffer;
  let restoredContentMd: string;
  const restoredDoc = new Y.Doc();
  try {
    snapshotBuffer = Buffer.from(fromBase64Strict(yjsSnapshot));
    Y.applyUpdate(restoredDoc, new Uint8Array(snapshotBuffer));
    restoredContentMd = restoredDoc.getText(SHARED_TEXT_NAME).toString();
  } catch {
    return { ok: false, error: "Invalid Yjs snapshot", status: 400 };
  } finally {
    restoredDoc.destroy();
  }
  const restoredTitle = deriveNoteTitle(restoredContentMd);
  const restoredDataProperties = dataPropertiesForContent(restoredContentMd);
  // Anchoring may UPDATE through the pool: do it before taking the row lock.
  const anchored = await getAnchoredYjsState({ noteId, signal });
  if (!anchored) return { ok: false, error: "Note not found", status: 404 };
  const restoreTopic = createYjsTopic();
  const legacyTopic = await legacyYjsTopicInfo(noteId);

  let pendingRestoreMarker: { cursor: string; revision: string } | undefined;
  const restored = await workspaceTransaction(async (tx): Promise<MutationResult<{ versionId: string }>> => {
    await tx`SELECT id FROM notebooks.notebooks WHERE id = ${existing.notebookId}::uuid FOR KEY SHARE`;
    const [current] = await tx<(DbYjsState & { locked_at: Date | null })[]>`
      SELECT yjs_snapshot, yjs_stream_cursor, content_md, yjs_restore_revision::text,
        yjs_history_incomplete, locked_at
      FROM notebooks.notes WHERE id = ${noteId}::uuid FOR NO KEY UPDATE
    `;
    if (!current) return { ok: false, error: "Note not found", status: 404 };
    if (current.locked_at) return { ok: false, error: "Cannot restore locked note", status: 403 };
    if (current.yjs_restore_revision !== anchored.restoreRevision)
      return { ok: false, error: "Note snapshot changed during replay; retry from its current state", status: 409 };
    signal.throwIfAborted();
    // Matches SQL `IS DISTINCT FROM`: only a changed projection counts as an update.
    const changed = current.content_md !== restoredContentMd;
    // Capture live content before the ordered generation marker. Its CAS
    // rejects a concurrent old-generation publication; admission after the
    // marker rejects old input without taking a SQL delivery lock.
    const restoreLatest = await restoreTopic.latestCursor({ tenantId: noteId });

    const live = new Y.Doc({ gc: true });
    try {
      try {
        if (current.yjs_snapshot) Y.applyUpdate(live, current.yjs_snapshot, "snapshot");
        else if (current.content_md) live.getText(SHARED_TEXT_NAME).insert(0, current.content_md);
      } catch {
        return { ok: false, error: "Restore only supports new empty notes. Create a new note and restore there.", status: 400 };
      }
      if (restoreLatest)
        await notebooksTextLog.replay({
          docId: noteId,
          after: current.yjs_stream_cursor,
          until: restoreLatest,
          doc: live,
          restoreRevision: current.yjs_restore_revision,
          signal,
        });
      signal.throwIfAborted();
      // Whitespace and unresolved updates are user data too. Never replace a
      // base whose accepted content is nonempty or cannot yet be reconstructed.
      if (live.getText(SHARED_TEXT_NAME).length || live.store.pendingStructs || live.store.pendingDs)
        return {
          ok: false,
          error: "Restore only supports new empty notes. Create a new note and restore there.",
          status: 400,
        };
    } finally {
      live.destroy();
    }
    // The CAS excludes every old-generation publication before the row commits.
    // Live sessions reopen on this marker, even if outbox delivery is delayed.
    const marker = await restoreTopic.publish({
      tenantId: noteId,
      expectedAfter: restoreLatest,
      data: {
        kind: "freeze",
        payload: "",
        restoreRevision: (BigInt(current.yjs_restore_revision) + 1n).toString(),
        originNodeId: sharedTextNodeId,
        originPeerId: null,
      },
    });
    pendingRestoreMarker = { cursor: marker.cursor, revision: current.yjs_restore_revision };
    const result = await tx`
      UPDATE notebooks.notes
      SET yjs_snapshot = ${snapshotBuffer},
          yjs_stream_cursor = ${marker.cursor},
          yjs_stream_seq = ${restoreTopic.cursorSequence(marker.cursor)},
          yjs_restore_revision = yjs_restore_revision + 1,
          yjs_legacy_seq = CASE WHEN ${legacyTopic?.lastSequence ?? null}::bigint IS NULL THEN yjs_legacy_seq
            ELSE GREATEST(COALESCE(yjs_legacy_seq, 0), ${legacyTopic?.lastSequence ?? null}::bigint) END,
          yjs_snapshot_at = now(),
          content_md = ${restoredContentMd},
          data_properties = ${restoredDataProperties}::jsonb,
          title = ${restoredTitle},
          title_projection_version = 1,
          updated_at = now()
      WHERE id = ${noteId}::uuid
        AND locked_at IS NULL
    `;
    if (result.count === 0) return { ok: false, error: "Failed to restore snapshot", status: 500 };

    // Keep the restored row and its history entry atomic.
    const [version] = await tx<{ id: string }[]>`
      INSERT INTO notebooks.note_versions (note_id, yjs_snapshot, content_md, created_by)
      VALUES (${noteId}::uuid, ${snapshotBuffer}, ${restoredContentMd}, ${createdBy}::uuid)
      RETURNING id
    `;
    if (!version) throw new Error("Failed to create restored note version");
    if (createdBy) {
      await tx`
        INSERT INTO notebooks.note_version_contributors (version_id, actor_kind, actor_id)
        VALUES (${version.id}::uuid, 'user', ${createdBy}::uuid)
      `;
    }
    if (changed) await markNoteUpdated(tx, noteId);
    await reindexNoteRefsSafe({ noteId, notebookId: existing.notebookId, contentMd: restoredContentMd }, tx);
    await activity.record(
      {
        notebookId: existing.notebookId,
        noteId,
        noteVersionId: version.id,
        actor: createdBy ? { kind: "user", id: createdBy } : { kind: "system", id: null },
        action: "note.restored",
      },
      tx,
    );
    await noteUpdated(existing, tx);
    return { ok: true, data: { versionId: version.id } };
  }).catch(async (error) => {
    if (pendingRestoreMarker) {
      const committed = await getRoomAccessState({ noteId });
      if (committed?.restoreRevision === pendingRestoreMarker.revision)
        await restoreTopic.publish({
          tenantId: noteId,
          expectedAfter: pendingRestoreMarker.cursor,
          data: {
            kind: "freeze",
            payload: "",
            restoreRevision: committed.restoreRevision,
            originNodeId: sharedTextNodeId,
            originPeerId: null,
          },
        });
    }
    if (error instanceof ConflictError)
      return { ok: false as const, error: "Note changed during restore; retry from its current state", status: 409 as const };
    throw error;
  });

  if (!restored.ok) return restored;

  const updated = await get({ id: noteId });
  return { ok: true, data: updated! };
};

/**
 * Get a version's snapshot with content_md. Scoped by `noteId` (see
 * `getVersionSnapshot`).
 */
export const getVersionWithContent = async (params: {
  noteId: string;
  versionId: string;
}): Promise<{ createdAt: string; yjsSnapshot: Uint8Array; contentMd: string | null } | null> => {
  if (!VERSION_ID_REGEX.test(params.versionId)) return null;
  const [row] = await sql<{ created_at: Date; yjs_snapshot: Buffer; content_md: string | null }[]>`
    SELECT created_at, yjs_snapshot, content_md FROM notebooks.note_versions
    WHERE id = ${params.versionId}::uuid AND note_id = ${params.noteId}::uuid
  `;

  return row
    ? {
        createdAt: row.created_at.toISOString(),
        yjsSnapshot: new Uint8Array(row.yjs_snapshot),
        contentMd: row.content_md,
      }
    : null;
};

const versionMarkdown = (version: { contentMd: string | null; yjsSnapshot: Uint8Array }): string => {
  if (version.contentMd !== null) return version.contentMd;
  const doc = createDocFromState(version.yjsSnapshot, null);
  try {
    return doc.getText(SHARED_TEXT_NAME).toString();
  } finally {
    doc.destroy();
  }
};

/**
 * The text of the newest saved version of a note from before `before`, or null when the note has none that old. The
 * details compare it with the current text heading by heading ("changed since yesterday"), once when they open. One
 * statement on `idx_note_versions_note (note_id, created_at DESC)`; the snapshot comes along only for a version saved
 * without its Markdown.
 */
export const getLatestVersionBefore = async (params: {
  noteId: string;
  before: Date;
}): Promise<{ createdAt: string; contentMd: string } | null> => {
  const [row] = await sql<{ created_at: Date; content_md: string | null; yjs_snapshot: Buffer | null }[]>`
    SELECT created_at, content_md, CASE WHEN content_md IS NULL THEN yjs_snapshot END AS yjs_snapshot
    FROM notebooks.note_versions
    WHERE note_id = ${params.noteId}::uuid AND created_at < ${params.before.toISOString()}::timestamptz
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `;
  if (!row) return null;
  return {
    createdAt: row.created_at.toISOString(),
    contentMd: versionMarkdown({ contentMd: row.content_md, yjsSnapshot: new Uint8Array(row.yjs_snapshot ?? []) }),
  };
};

export type NoteVersionText = NoteVersion & { contentMd: string; cursor: string };

/** A place in a note's versions: the time as the database keeps it, finer than an address, and the id beside it. */
const VERSION_CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)_([0-9a-f-]{36})$/;
export const isVersionCursor = (cursor: string): boolean => {
  const [, , id] = VERSION_CURSOR.exec(cursor) ?? [];
  return id !== undefined && VERSION_ID_REGEX.test(id);
};

/**
 * Versions of a note with their text, newest first: those after `after`, or the ones `versionIds` names, without those
 * that are gone. A version that is saved meanwhile moves no later page.
 */
export const listVersionTexts = async (params: {
  noteId: string;
  after?: string;
  versionIds?: readonly string[];
  limit: number;
}): Promise<NoteVersionText[]> => {
  const [, time = null, id = null] = (params.after && VERSION_CURSOR.exec(params.after)) || [];
  const ids = params.versionIds ? toPgUuidArray(params.versionIds.filter((id) => VERSION_ID_REGEX.test(id))) : null;
  const rows = await sql<(DbNoteVersion & { content_md: string | null; yjs_snapshot: Buffer | null; cursor: string })[]>`
    SELECT version.id, version.note_id, version.created_by, version.created_at, ${versionContributors()} AS contributors,
      version.content_md, CASE WHEN version.content_md IS NULL THEN version.yjs_snapshot END AS yjs_snapshot,
      to_char(version.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '_' || version.id AS cursor
    FROM notebooks.note_versions version
    WHERE version.note_id = ${params.noteId}::uuid
      AND (${ids}::uuid[] IS NULL OR version.id = ANY(${ids}::uuid[]))
      AND (${time}::timestamptz IS NULL OR (version.created_at, version.id) < (${time}::timestamptz, ${id}::uuid))
    ORDER BY version.created_at DESC, version.id DESC
    LIMIT ${params.limit}
  `;
  return rows.map((row) => ({
    ...mapToNoteVersion(row),
    contentMd: versionMarkdown({ contentMd: row.content_md, yjsSnapshot: new Uint8Array(row.yjs_snapshot ?? []) }),
    cursor: row.cursor,
  }));
};

/** When a version of this note was saved; null for one that is gone or belongs to another note. */
export const versionTime = async (params: { noteId: string; versionId: string }): Promise<string | null> => {
  if (!VERSION_ID_REGEX.test(params.versionId)) return null;
  const [row] = await sql<{ created_at: Date }[]>`
    SELECT created_at FROM notebooks.note_versions WHERE id = ${params.versionId}::uuid AND note_id = ${params.noteId}::uuid
  `;
  return row?.created_at.toISOString() ?? null;
};

const restoreInPlaceLocked = async (params: {
  noteId: string;
  versionId: string;
  createdBy: string | null;
  actor?: { kind: "user" | "service_account"; id: string };
}): Promise<MutationResult<{ note: Note; changed: boolean; previousVersionId: string | null; versionId: string | null }>> => {
  const existing = await getWithContent({ id: params.noteId });
  if (!existing) return { ok: false, error: "Note not found", status: 404 };
  if (existing.lockedAt) return { ok: false, error: "Cannot restore locked note", status: 403 };
  const version = await getVersionWithContent(params);
  if (!version) return { ok: false, error: "Version not found", status: 404 };
  const contentMd = versionMarkdown(version);
  let previousVersionId: string | null = null;
  let result: SharedTextEditResult<NoteTextSaved>;
  try {
    result = await noteDocuments.edit(
      params.noteId,
      {
        actor: params.actor ?? (params.createdBy ? { kind: "user", id: params.createdBy } : null),
        context: {
          createdBy: params.createdBy,
          restoredBy: params.actor ?? (params.createdBy ? { kind: "user", id: params.createdBy } : { kind: "system", id: null }),
        },
      },
      async (current) => {
        const liveText = current.text;
        if (liveText === contentMd) return liveText;
        const previousVersion = await sql.begin(async (tx) => {
          await tx`SELECT id FROM notebooks.notes WHERE id = ${params.noteId}::uuid FOR UPDATE`;
          const [latest] = await tx<{ id: string; content_md: string | null }[]>`
        SELECT id, content_md FROM notebooks.note_versions
        WHERE note_id = ${params.noteId}::uuid
        ORDER BY created_at DESC, id DESC LIMIT 1
      `;
          if (latest?.content_md === liveText) return { id: latest.id, inserted: false };
          const id = await insertNoteVersion(tx, {
            noteId: params.noteId,
            yjsState: current.state(),
            contentMd: liveText,
            createdBy: null,
            contributors: current.contributors,
            force: true,
          });
          return { id, inserted: id !== null };
        });
        previousVersionId = previousVersion.id;
        if (!previousVersionId) {
          if (!(await get({ id: params.noteId }))) throw new NoteTextAbort({ ok: false, error: "Note not found", status: 404 });
          throw new NoteTextAbort({ ok: false, error: "Note version changed during restore; retry from its current state", status: 409 });
        }
        if (previousVersion.inserted) {
          for (const contributor of current.contributors) {
            const bucketStartedAt = new Date(contributor.lastContributedAt);
            bucketStartedAt.setUTCMinutes(0, 0, 0);
            await activity.record({
              notebookId: existing.notebookId,
              noteId: params.noteId,
              noteVersionId: previousVersionId,
              actor: { kind: contributor.kind, id: contributor.id },
              action: "note.edited",
              bucketStartedAt,
              occurredAt: contributor.lastContributedAt,
            });
          }
        }
        return contentMd;
      },
    );
  } catch (error) {
    if (error instanceof NoteTextAbort) return error.result;
    throw error;
  }
  if (result.status !== "edited" && result.status !== "unchanged") return noteTextFailure(result);
  if (result.status === "unchanged") {
    const note = await get({ id: params.noteId });
    return note
      ? { ok: true, data: { note, changed: false, previousVersionId: null, versionId: null } }
      : { ok: false, error: "Note not found", status: 404 };
  }
  if (!result.saved.ok) return result.saved;
  const note = await get({ id: params.noteId });
  return note
    ? { ok: true, data: { note, changed: true, previousVersionId, versionId: result.saved.data.versionId } }
    : { ok: false, error: "Note not found", status: 404 };
};

/**
 * Restores run one at a time per note: two restores replayed from the same state would publish the same insert twice,
 * and Yjs keeps both. A later restore sees the earlier one's published state and becomes a no-op or a correct diff.
 * The lock lives in Sync, not in Postgres, so a waiting restore holds no database connection.
 */
const noteRestoreLocks = lazySync((sync) => sync.mutex({ id: "notebooks:note-restore", ttlMs: 60_000 }));

/** Prepare the restore lock before the application accepts its first restore. */
export const prepareNoteRestoreLocks = async (): Promise<void> => {
  await noteRestoreLocks().ready();
};

export const restoreInPlace = async (params: {
  noteId: string;
  versionId: string;
  createdBy: string | null;
  actor?: { kind: "user" | "service_account"; id: string };
}): Promise<MutationResult<{ note: Note; changed: boolean; previousVersionId: string | null; versionId: string | null }>> => {
  const restored = await noteRestoreLocks().withLock({ resource: params.noteId }, () => restoreInPlaceLocked(params));
  return restored ?? { ok: false, error: "Another restore of this note is still running; retry from its current state", status: 409 };
};

export const restoreAsCopy = async (params: {
  noteId: string;
  versionId: string;
  creatorId: string | null;
  actor?: activity.NotebookActivityIdentity;
  locale?: string;
}): Promise<MutationResult<Note>> => {
  const existing = await get({ id: params.noteId });
  if (!existing) return { ok: false, error: "Note not found", status: 404 };
  const version = await getVersionWithContent(params);
  if (!version) return { ok: false, error: "Version not found", status: 404 };
  return create({
    data: { notebookId: existing.notebookId, parentId: existing.parentId ?? undefined, contentMd: versionMarkdown(version) },
    creatorId: params.creatorId,
    actor: params.actor,
    locale: params.locale,
    placement: { after: existing.id },
    exactContent: true,
  });
};

/**
 * Copy a note to another notebook.
 */
export const copyToNotebook = async (params: {
  noteId: string;
  targetNotebookId: string;
  targetParentId?: string | null;
  creatorId: string | null;
}): Promise<MutationResult<Note>> => {
  const { noteId, targetNotebookId, targetParentId, creatorId } = params;

  const source = await getWithContent({ id: noteId });
  if (!source) {
    return { ok: false, error: "Source note not found", status: 404 };
  }

  let contentMd = source.contentMd;
  try {
    if (contentMd === null && source.yjsSnapshot) {
      const doc = createDocFromState(fromBase64Strict(source.yjsSnapshot), null);
      contentMd = doc.getText(SHARED_TEXT_NAME).toString();
      doc.destroy();
    }
  } catch (error) {
    log.error("Failed to decode copied note content", {
      sourceNoteId: noteId,
      error,
    });
    return { ok: false, error: "Failed to copy note content", status: 500 };
  }
  return create({
    data: {
      notebookId: targetNotebookId,
      parentId: targetParentId ?? undefined,
      contentMd: contentMd ?? undefined,
    },
    creatorId,
  });
};
