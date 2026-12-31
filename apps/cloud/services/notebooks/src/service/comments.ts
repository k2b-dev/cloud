import { sql } from "@k2b/cloud";
import { err, fail, ok, type PageParams, type Paginated, paginate, type Result } from "@k2b/stdlib";
import { publishNotebooksEvent } from "../app-events";
import { generateUniqueShortId } from "../lib/short-id";
import * as activity from "./activity";
import { type HistoryActor, type HistoryNames, historyNames } from "./history-names";
import * as workspaceEvents from "./workspace-events";

export const COMMENT_CONTENT_MAX_LENGTH = 5_000;
export const COMMENT_MUTATION_WINDOW_MS = 10 * 60 * 1000;

export type NoteComment = {
  id: string;
  shortId: string;
  noteId: string;
  authorUserId: string | null;
  authorDisplayName: string;
  authorAvatarHash: string | null;
  content: string;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
  canDelete: boolean;
};

type DbNoteComment = {
  id: string;
  short_id: string;
  note_id: string;
  author_user_id: string | null;
  author_display_name: string;
  author_account_id: string | null;
  author_avatar_hash: string | null;
  content: string;
  created_at: Date;
  updated_at: Date;
};

export const canMutateComment = (
  comment: { authorUserId: string | null; createdAt: string | Date },
  viewerUserId?: string | null,
  now = Date.now(),
): boolean =>
  Boolean(
    viewerUserId && comment.authorUserId === viewerUserId && now - new Date(comment.createdAt).getTime() <= COMMENT_MUTATION_WINDOW_MS,
  );

const authorOf = (row: DbNoteComment): HistoryActor =>
  row.author_account_id
    ? { kind: "service_account", id: row.author_account_id, personId: row.author_user_id }
    : { kind: "user", id: row.author_user_id };

/** The stored name is shown only where Cloud no longer knows who wrote the comment. */
const mapComment = (row: DbNoteComment, names: HistoryNames, viewerUserId?: string | null): NoteComment => {
  const author = names.of(authorOf(row));
  const mutable = canMutateComment({ authorUserId: row.author_user_id, createdAt: row.created_at }, viewerUserId);
  return {
    id: row.id,
    shortId: row.short_id,
    noteId: row.note_id,
    authorUserId: row.author_user_id,
    authorDisplayName: author.known ? author.name : row.author_display_name,
    authorAvatarHash: row.author_avatar_hash,
    content: row.content,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    canEdit: mutable,
    canDelete: mutable,
  };
};

const mapComments = async (rows: readonly DbNoteComment[], reader: { userId?: string | null; locale?: string }) => {
  const names = historyNames(reader.locale);
  await names.load(rows.map(authorOf));
  return rows.map((row) => mapComment(row, names, reader.userId));
};

const verifyNoteInNotebook = async (config: { notebookId: string; noteId: string }): Promise<boolean> => {
  const [row] = await sql<{ id: string }[]>`
    SELECT id
    FROM notebooks.notes
    WHERE id = ${config.noteId}::uuid
      AND notebook_id = ${config.notebookId}::uuid
  `;
  return Boolean(row);
};

export const getByShortId = async (config: {
  shortId: string;
  viewerUserId?: string | null;
  locale?: string;
}): Promise<NoteComment | null> => {
  const [row] = await sql<DbNoteComment[]>`
    SELECT
      comment.id,
      comment.short_id,
      comment.note_id,
      comment.author_user_id,
      comment.author_display_name,
      comment.author_account_id,
      author.avatar_hash AS author_avatar_hash,
      comment.content,
      comment.created_at,
      comment.updated_at
    FROM notebooks.note_comments comment
    LEFT JOIN auth.users author ON author.id = comment.author_user_id
    WHERE comment.short_id = ${config.shortId}
  `;
  return row ? (await mapComments([row], { userId: config.viewerUserId, locale: config.locale }))[0]! : null;
};

/** Lists a bounded page newest first. Consumers reverse loaded pages for chronological display. */
export const listPage = async (config: {
  notebookId: string;
  noteId: string;
  viewerUserId?: string | null;
  pagination?: PageParams;
  offset?: number;
  locale?: string;
}): Promise<Paginated<NoteComment>> => {
  const { page, perPage, offset: pageOffset } = paginate(config.pagination ?? { page: 1, perPage: 30 });
  const offset = config.offset ?? pageOffset;
  if (!(await verifyNoteInNotebook(config))) return { items: [], page, perPage, total: 0, hasNext: false };

  const [[countRow], rows] = await Promise.all([
    sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM notebooks.note_comments
      WHERE note_id = ${config.noteId}::uuid
    `,
    sql<DbNoteComment[]>`
      SELECT
        comment.id,
        comment.short_id,
        comment.note_id,
        comment.author_user_id,
        comment.author_display_name,
      comment.author_account_id,
        author.avatar_hash AS author_avatar_hash,
        comment.content,
        comment.created_at,
        comment.updated_at
      FROM notebooks.note_comments comment
      LEFT JOIN auth.users author ON author.id = comment.author_user_id
      WHERE comment.note_id = ${config.noteId}::uuid
      ORDER BY comment.created_at DESC, comment.id DESC
      LIMIT ${perPage}
      OFFSET ${offset}
    `,
  ]);
  const total = countRow?.count ?? 0;
  return {
    items: await mapComments(rows, { userId: config.viewerUserId, locale: config.locale }),
    page,
    perPage,
    total,
    hasNext: offset + rows.length < total,
  };
};

const accountOf = (actor: activity.NotebookActivityIdentity) => (actor.kind === "service_account" ? actor.id : null);

const validateContent = (content: string): Result<string> => {
  const trimmed = content.trim();
  if (!trimmed) return fail(err.badInput("Comment content is required"));
  if (trimmed.length > COMMENT_CONTENT_MAX_LENGTH) {
    return fail(err.badInput(`Comment must be ${COMMENT_CONTENT_MAX_LENGTH} characters or fewer`));
  }
  return ok(trimmed);
};

export const create = async (config: {
  notebookId: string;
  noteId: string;
  authorUserId: string;
  /** Who acted for this person: the person, or a program with all their rights. */
  actor: activity.NotebookActivityIdentity;
  locale?: string;
  authorDisplayName: string;
  content: string;
}): Promise<Result<NoteComment>> => {
  const content = validateContent(config.content);
  if (!content.ok) return content;
  if (!(await verifyNoteInNotebook(config))) return fail(err.notFound("Note"));

  const shortId = await generateUniqueShortId("comment");
  const row = await workspaceEvents.workspaceTransaction(async (tx) => {
    const [row] = await tx<DbNoteComment[]>`
    WITH inserted AS (
      INSERT INTO notebooks.note_comments (short_id, note_id, author_user_id, author_display_name, author_account_id, content)
      VALUES (${shortId}, ${config.noteId}::uuid, ${config.authorUserId}::uuid, ${config.authorDisplayName},
        ${accountOf(config.actor)}::uuid, ${content.data})
      RETURNING id, short_id, note_id, author_user_id, author_display_name, author_account_id, content, created_at, updated_at
    )
    SELECT
      inserted.id,
      inserted.short_id,
      inserted.note_id,
      inserted.author_user_id,
      inserted.author_display_name,
      inserted.author_account_id,
      author.avatar_hash AS author_avatar_hash,
      inserted.content,
      inserted.created_at,
      inserted.updated_at
    FROM inserted
    LEFT JOIN auth.users author ON author.id = inserted.author_user_id
  `;
    if (row) {
      const [notebook] = await tx<{ short_id: string }[]>`SELECT short_id FROM notebooks.notebooks WHERE id = ${config.notebookId}::uuid`;
      if (!notebook) throw new Error("Comment event names a missing notebook");
      await publishNotebooksEvent(tx, "comment.created", row.short_id, notebook.short_id);
      await activity.record(
        {
          notebookId: config.notebookId,
          noteId: config.noteId,
          actor: config.actor,
          action: "comment.created",
          metadata: { commentId: row.short_id },
        },
        tx,
      );
      await workspaceEvents.noteCommentsChanged({ notebookId: config.notebookId, noteId: config.noteId }, tx);
    }
    return row;
  });
  if (!row) return fail(err.internal("Failed to create comment"));

  return ok((await mapComments([row], { userId: config.authorUserId, locale: config.locale }))[0]!);
};

export const update = async (config: {
  notebookId: string;
  noteId: string;
  commentId: string;
  authorUserId: string;
  /** Who acted for this person: the person, or a program with all their rights. */
  actor: activity.NotebookActivityIdentity;
  locale?: string;
  content: string;
}): Promise<Result<NoteComment>> => {
  const content = validateContent(config.content);
  if (!content.ok) return content;
  if (!(await verifyNoteInNotebook(config))) return fail(err.notFound("Note"));

  const existing = await getByShortId({ shortId: config.commentId, viewerUserId: config.authorUserId });
  if (!existing || existing.noteId !== config.noteId) return fail(err.notFound("Comment"));
  if (existing.authorUserId !== config.authorUserId) return fail(err.forbidden("Only the author may edit this comment"));
  if (!existing.canEdit) return fail(err.forbidden("Comments can only be edited within 10 minutes"));

  const row = await workspaceEvents.workspaceTransaction(async (tx) => {
    const [row] = await tx<DbNoteComment[]>`
    WITH updated AS (
      UPDATE notebooks.note_comments
      SET content = ${content.data}, updated_at = now()
      WHERE id = ${existing.id}::uuid
        AND note_id = ${config.noteId}::uuid
        AND author_user_id = ${config.authorUserId}::uuid
        AND created_at >= now() - interval '10 minutes'
      RETURNING id, short_id, note_id, author_user_id, author_display_name, author_account_id, content, created_at, updated_at
    )
    SELECT
      updated.id,
      updated.short_id,
      updated.note_id,
      updated.author_user_id,
      updated.author_display_name,
      updated.author_account_id,
      author.avatar_hash AS author_avatar_hash,
      updated.content,
      updated.created_at,
      updated.updated_at
    FROM updated
    LEFT JOIN auth.users author ON author.id = updated.author_user_id
  `;
    if (row) {
      await activity.record(
        {
          notebookId: config.notebookId,
          noteId: config.noteId,
          actor: config.actor,
          action: "comment.updated",
          metadata: { commentId: row.short_id },
        },
        tx,
      );
      await workspaceEvents.noteCommentsChanged({ notebookId: config.notebookId, noteId: config.noteId }, tx);
    }
    return row;
  });
  if (!row) return fail(err.forbidden("Comments can only be edited within 10 minutes"));

  return ok((await mapComments([row], { userId: config.authorUserId, locale: config.locale }))[0]!);
};

export const remove = async (config: {
  notebookId: string;
  noteId: string;
  commentId: string;
  authorUserId: string;
  /** Who acted for this person: the person, or a program with all their rights. */
  actor: activity.NotebookActivityIdentity;
  locale?: string;
}): Promise<Result<void>> => {
  if (!(await verifyNoteInNotebook(config))) return fail(err.notFound("Note"));
  const existing = await getByShortId({ shortId: config.commentId, viewerUserId: config.authorUserId });
  if (!existing || existing.noteId !== config.noteId) return fail(err.notFound("Comment"));
  if (existing.authorUserId !== config.authorUserId) return fail(err.forbidden("Only the author may delete this comment"));
  if (!existing.canDelete) return fail(err.forbidden("Comments can only be deleted within 10 minutes"));

  const deleted = await workspaceEvents.workspaceTransaction(async (tx) => {
    const [deleted] = await tx<{ id: string }[]>`
    DELETE FROM notebooks.note_comments
    WHERE id = ${existing.id}::uuid
      AND note_id = ${config.noteId}::uuid
      AND author_user_id = ${config.authorUserId}::uuid
      AND created_at >= now() - interval '10 minutes'
    RETURNING id
  `;
    if (deleted) {
      await activity.record(
        {
          notebookId: config.notebookId,
          noteId: config.noteId,
          actor: config.actor,
          action: "comment.deleted",
          metadata: { commentId: existing.shortId },
        },
        tx,
      );
      await workspaceEvents.noteCommentsChanged({ notebookId: config.notebookId, noteId: config.noteId }, tx);
    }
    return deleted;
  });
  if (!deleted) return fail(err.forbidden("Comments can only be deleted within 10 minutes"));

  return ok(undefined);
};
