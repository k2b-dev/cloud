import { sql } from "@k2b/cloud";
import { escapeLikePattern } from "@k2b/cloud/services";
import { type DateContext, type PageParams, type Paginated, paginate } from "@k2b/stdlib";
import type { MutationResult, SpaceComment } from "@/contracts";
import { publishSpacesEvent } from "../app-events";
import { withShortId } from "../lib/short-id";
import * as activity from "./activity";
import { publishSpaceChange, spacesLive } from "./live";
import { holderOf, holdersOf, nameAccounts, type SpaceAccount, type SpaceReader, sameHolder } from "./people";
import { resolveRecurringOccurrence } from "./recurrence";

// ==========================
// Comments Service
// ==========================

type DbComment = {
  id: string;
  item_id: string;
  recurrence_id: Date | null;
  user_id: string | null;
  service_account_id: string | null;
  content: string;
  created_at: Date;
  updated_at: Date;
};

type SqlExecutor = typeof sql;

export const COMMENT_MUTATION_WINDOW_MS = 10 * 60 * 1000;

const isValidOccurrenceScope = async (db: SqlExecutor, itemId: string, recurrenceId: string, dateConfig?: DateContext) => {
  const [item] = await db<
    {
      id: string;
      title: string;
      starts_at: Date | null;
      ends_at: Date | null;
      all_day: boolean;
      recurrence_rrule: string | null;
      recurrence_dtstart: Date | null;
      recurrence_exdate: Date[] | null;
      recurring_event_id: string | null;
    }[]
  >`
    SELECT id, title, starts_at, ends_at, all_day, recurrence_rrule, recurrence_dtstart, recurrence_exdate, recurring_event_id
    FROM spaces.items
    WHERE id = ${itemId}
    FOR SHARE
  `;
  if (!item?.starts_at || !item.ends_at || !item.recurrence_rrule || item.recurring_event_id) return false;

  return Boolean(
    resolveRecurringOccurrence({
      event: {
        id: item.id,
        title: item.title,
        start: item.starts_at,
        end: item.ends_at,
        allDay: item.all_day,
        recurrence: {
          rrule: item.recurrence_rrule,
          dtstart: item.recurrence_dtstart ?? item.starts_at,
          exdate: item.recurrence_exdate ?? [],
        },
      },
      recurrenceId,
      dateConfig,
    }),
  );
};

const COLUMNS = () => sql`c.id, c.item_id, c.recurrence_id, c.user_id, c.service_account_id, c.content, c.created_at, c.updated_at`;

/** The account that wrote a comment, or null once the person is gone. */
const authorOf = (row: Pick<DbComment, "user_id" | "service_account_id">): SpaceAccount | null =>
  row.user_id ? { kind: "user", id: row.user_id } : row.service_account_id ? { kind: "service_account", id: row.service_account_id } : null;

/**
 * Comments as one reader sees them. What a person wrote in the browser and through a program with all their rights is
 * theirs on both sides, and the name says through which program.
 */
const present = async (rows: readonly DbComment[], reader: SpaceReader | null, db: SqlExecutor = sql): Promise<SpaceComment[]> => {
  if (rows.length === 0) return [];
  const authors = rows.map(authorOf);
  const [names, holders, me] = await Promise.all([
    nameAccounts(authors, reader?.locale ?? null),
    holdersOf(authors, db),
    reader && holderOf(reader, db),
  ]);
  return rows.map((row, index) => {
    const holder = holders[index] ?? null;
    const name = names[index];
    const canChange =
      holder !== null &&
      holder.kind === me?.kind &&
      holder.id === me.id &&
      Date.now() - row.created_at.getTime() <= COMMENT_MUTATION_WINDOW_MS;
    return {
      id: row.id,
      itemId: row.item_id,
      recurrenceId: row.recurrence_id?.toISOString() ?? null,
      userId: holder?.kind === "user" ? holder.id : null,
      userName: name?.known ? name.label : null,
      userAvatarHash: name?.avatarHash ?? null,
      content: row.content,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      canEdit: canChange,
      canDelete: canChange,
    };
  });
};

/**
 * Lists one bounded page of comments. Rows are fetched newest-first so page 1
 * always contains the current conversation tail, then reversed for display.
 */
export const list = async (params: {
  itemId: string;
  recurrenceId?: string | null;
  /** Who reads the names, or null for nobody. */
  reader: SpaceReader | null;
  pagination?: PageParams;
  query?: string;
}): Promise<Paginated<SpaceComment>> => {
  const { page, perPage, offset } = paginate(params.pagination ?? { page: 1, perPage: 50 });
  const query = params.query?.trim();
  const pattern = query ? `%${escapeLikePattern(query)}%` : null;
  const recurrenceId = params.recurrenceId ?? null;
  const [countRow] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM spaces.comments c
    WHERE c.item_id = ${params.itemId}
      AND c.recurrence_id IS NOT DISTINCT FROM ${recurrenceId}::timestamptz
      AND (${pattern}::text IS NULL OR c.content ILIKE ${pattern})
  `;
  const rows = await sql<DbComment[]>`
    SELECT ${COLUMNS()} FROM spaces.comments c
    WHERE c.item_id = ${params.itemId}
      AND c.recurrence_id IS NOT DISTINCT FROM ${recurrenceId}::timestamptz
      AND (${pattern}::text IS NULL OR c.content ILIKE ${pattern})
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT ${perPage}
    OFFSET ${offset}
  `;
  const total = countRow?.count ?? 0;
  return {
    items: await present(rows.reverse(), params.reader),
    page,
    perPage,
    total,
    hasNext: page * perPage < total,
  };
};

/**
 * Get a comment by ID
 */
export const get = async (params: { id: string; reader: SpaceReader | null }): Promise<SpaceComment | null> => {
  const rows = await sql<DbComment[]>`SELECT ${COLUMNS()} FROM spaces.comments c WHERE c.id = ${params.id}`;
  const [comment] = await present(rows, params.reader);
  return comment ?? null;
};

/** Whether this reader wrote a comment, however long ago. */
export const isOwn = async (params: { id: string; reader: SpaceReader }): Promise<boolean> => {
  const [row] = await sql<DbComment[]>`SELECT ${COLUMNS()} FROM spaces.comments c WHERE c.id = ${params.id}`;
  const author = row && authorOf(row);
  return Boolean(author && (await sameHolder(params.reader, author)));
};

const REFUSALS = {
  edit: {
    foreign: { ok: false, error: "Cannot edit another user's comment", status: 403 },
    late: { ok: false, error: "Comments can only be edited within 10 minutes", status: 403 },
  },
  delete: {
    foreign: { ok: false, error: "Cannot delete another user's comment", status: 403 },
    late: { ok: false, error: "Comments can only be deleted within 10 minutes", status: 403 },
  },
} as const;

/** Locks the comment that this reader may still change, or says why they may not. */
const lockOwn = async (id: string, reader: SpaceReader, change: "edit" | "delete", db: SqlExecutor): Promise<MutationResult<DbComment>> => {
  const [row] = await db<(DbComment & { open: boolean })[]>`
    SELECT ${COLUMNS()}, c.created_at >= now() - interval '10 minutes' AS open FROM spaces.comments c WHERE c.id = ${id} FOR UPDATE
  `;
  if (!row) return { ok: false, error: "Comment not found", status: 404 };
  const author = authorOf(row);
  if (!author || !(await sameHolder(reader, author, db))) return REFUSALS[change].foreign;
  if (!row.open) return REFUSALS[change].late;
  return { ok: true, data: row };
};

/**
 * Create a new comment
 */
export const create = async (params: {
  requestId?: string;
  itemId: string;
  recurrenceId?: string | null;
  dateConfig?: DateContext;
  /** The account that writes. */
  author: SpaceAccount;
  reader: SpaceReader;
  content: string;
}): Promise<MutationResult<SpaceComment>> => {
  const { itemId, author, content } = params;
  const id = params.requestId ?? crypto.randomUUID();
  const recurrenceId = params.recurrenceId ?? null;
  const userId = author.kind === "user" ? author.id : null;
  const serviceAccountId = author.kind === "service_account" ? author.id : null;

  const inserted = await withShortId("comment", (shortId) =>
    sql.begin(async (tx): Promise<MutationResult<{ row: DbComment }>> => {
      let item: { space_id: string; title: string } | undefined;
      if (recurrenceId) {
        if (!(await isValidOccurrenceScope(tx, itemId, recurrenceId, params.dateConfig))) {
          return { ok: false, error: "Recurring occurrence not found", status: 404 };
        }
      }
      [item] = await tx<{ space_id: string; title: string }[]>`
        SELECT space_id, title FROM spaces.items WHERE id = ${itemId} FOR SHARE
      `;
      if (!item) return { ok: false, error: "Item not found", status: 404 };

      const [row] = await tx<DbComment[]>`
      INSERT INTO spaces.comments (id, short_id, item_id, recurrence_id, user_id, service_account_id, content)
      VALUES (${id}::uuid, ${shortId}, ${itemId}, ${recurrenceId}, ${userId}, ${serviceAccountId}, ${content})
      ON CONFLICT (id) DO NOTHING
      RETURNING id, item_id, recurrence_id, user_id, service_account_id, content, created_at, updated_at
    `;
      if (!row) {
        const [existing] = await tx<(DbComment & { same_occurrence: boolean })[]>`
          SELECT id, item_id, recurrence_id, user_id, service_account_id, content, created_at, updated_at,
                 recurrence_id IS NOT DISTINCT FROM ${recurrenceId}::timestamptz AS same_occurrence
          FROM spaces.comments WHERE id = ${id}::uuid FOR SHARE
        `;
        // Anna can send the comment of her program again in the browser, and the other way round.
        const written = existing && authorOf(existing);
        if (
          !existing ||
          existing.item_id !== itemId ||
          !existing.same_occurrence ||
          !written ||
          !(await sameHolder(author, written, tx)) ||
          existing.content !== content
        ) {
          return { ok: false, error: "Request ID belongs to a different comment", status: 409 };
        }
        return { ok: true, data: { row: existing } };
      }
      const [space] = await tx<{ short_id: string }[]>`SELECT short_id FROM spaces.spaces WHERE id = ${item.space_id}::uuid`;
      if (!space) throw new Error("Spaces event names a missing space");
      await publishSpacesEvent(tx, "comment.created", shortId, space.short_id);
      await activity.record(
        {
          spaceId: item.space_id,
          itemId,
          actor: author,
          action: "comment.created",
          metadata: { itemTitle: item.title },
        },
        tx,
      );
      await publishSpaceChange(tx, { type: "item.updated", spaceId: item.space_id, itemId });
      return { ok: true, data: { row } };
    }),
  );
  if (!inserted.ok) return inserted;

  spacesLive.wake();
  const created = await get({ id: inserted.data.row.id, reader: params.reader });
  return created ? { ok: true, data: created } : { ok: false, error: "Failed to create comment", status: 500 };
};

/**
 * Update a comment
 */
export const update = async (params: {
  id: string;
  content: string;
  author: SpaceAccount;
  reader: SpaceReader;
}): Promise<MutationResult<SpaceComment>> => {
  const { id, content, author, reader } = params;
  const result = await sql.begin(async (tx): Promise<MutationResult<DbComment>> => {
    const existing = await lockOwn(id, reader, "edit", tx);
    if (!existing.ok) return existing;
    const [row] = await tx<DbComment[]>`
      UPDATE spaces.comments c SET content = ${content}, updated_at = now() WHERE c.id = ${id} RETURNING ${COLUMNS()}
    `;
    const [item] = await tx<{ space_id: string; title: string }[]>`
      SELECT space_id, title FROM spaces.items WHERE id = ${existing.data.item_id} FOR SHARE
    `;
    if (!row || !item) return { ok: false, error: "Item not found", status: 404 };
    await activity.record(
      {
        spaceId: item.space_id,
        itemId: row.item_id,
        actor: author,
        action: "comment.updated",
        metadata: { itemTitle: item.title },
        bucketStartedAt: new Date(new Date().setUTCMinutes(0, 0, 0)),
      },
      tx,
    );
    await publishSpaceChange(tx, { type: "item.updated", spaceId: item.space_id, itemId: row.item_id });
    return { ok: true, data: row };
  });
  if (!result.ok) return result;
  spacesLive.wake();
  const [comment] = await present([result.data], reader);
  return { ok: true, data: comment! };
};

/**
 * Delete a comment
 */
export const remove = async (params: { id: string; author: SpaceAccount; reader: SpaceReader }): Promise<MutationResult<void>> => {
  const { id, author, reader } = params;
  const result = await sql.begin(async (tx): Promise<MutationResult<void>> => {
    const existing = await lockOwn(id, reader, "delete", tx);
    if (!existing.ok) return existing;
    const itemId = existing.data.item_id;
    const [item] = await tx<{ space_id: string; title: string }[]>`
      SELECT space_id, title FROM spaces.items WHERE id = ${itemId} FOR SHARE
    `;
    if (!item) return { ok: false, error: "Item not found", status: 404 };
    await tx`DELETE FROM spaces.comments WHERE id = ${id}`;
    await activity.record(
      { spaceId: item.space_id, itemId, actor: author, action: "comment.deleted", metadata: { itemTitle: item.title } },
      tx,
    );
    await publishSpaceChange(tx, { type: "item.updated", spaceId: item.space_id, itemId });
    return { ok: true, data: undefined };
  });
  if (!result.ok) return result;
  spacesLive.wake();

  return { ok: true, data: undefined };
};
