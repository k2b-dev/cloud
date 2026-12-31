import { sql } from "@k2b/cloud";
import type { AccessSubject } from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import type { SpaceActivityAction } from "../overview-contracts";
import { WorkActorSchema } from "../work-contracts";
import { buildSpacePrincipalCondition } from "./access";
import { changeFacts, type ItemChanges, ItemChangesSchema, listDifference } from "./activity-metadata";
import { nameAccounts, type SpaceAccount } from "./people";
import { listReachableSpaceIds, type ReachableSpaceIds, reachableIdsForSql } from "./reach";

type SqlExecutor = typeof sql;

/** The durable work behind a change (`actorWorkload`), kept with the row so the history can present it later. */
export type SpaceActivityOrigin = { type: string; id: string };

export type SpaceActivityIdentity = {
  kind: "user" | "service_account" | "system";
  id: string | null;
  origin?: SpaceActivityOrigin;
};

export type SpaceActivityEvent = {
  id: string;
  space: { id: string; shortId: string; name: string; color: string };
  item: { id: string; shortId: string; title: string; kind?: "task" | "event" } | null;
  /** `gone`: a service account that no longer exists. */
  actor: SpaceActivityIdentity & { displayName: string; avatarHash: string | null; gone?: boolean };
  action: string;
  metadata: Record<string, unknown>;
  /** The value before and after, field by field; read only for the history of an item (`changes: true`). */
  changes?: ItemChanges;
  occurrenceCount: number;
  createdAt: string;
  lastOccurredAt: string;
  cursor?: string;
};

export type SpaceActivityPage = { items: SpaceActivityEvent[]; nextCursor: string | null };

type Cursor = { version: 1; lastOccurredAt: string; id: string };

export class InvalidActivityCursorError extends Error {
  constructor() {
    super("Invalid activity cursor");
    this.name = "InvalidActivityCursorError";
  }
}

type ActivityRow = {
  id: string | number;
  space_id: string;
  space_short_id: string;
  space_name: string;
  space_color: string;
  item_id: string | null;
  item_short_id: string | null;
  item_title: string | null;
  item_kind: "task" | "event";
  actor_kind: SpaceActivityIdentity["kind"];
  actor_id: string | null;
  action: string;
  metadata: Record<string, unknown> | string;
  occurrence_count: number;
  created_at: Date | string;
  last_occurred_at: Date | string;
  cursor_at: string;
};

const encodeCursor = (cursor: Omit<Cursor, "version">) => Buffer.from(JSON.stringify({ version: 1, ...cursor })).toString("base64url");

export const decodeActivityCursor = (value?: string): Cursor | null => {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<Cursor>;
    if (
      parsed.version !== 1 ||
      typeof parsed.lastOccurredAt !== "string" ||
      !Number.isFinite(Date.parse(parsed.lastOccurredAt)) ||
      typeof parsed.id !== "string" ||
      !/^[1-9]\d*$/.test(parsed.id) ||
      BigInt(parsed.id) > 9_223_372_036_854_775_807n
    )
      throw new Error();
    return parsed as Cursor;
  } catch {
    throw new InvalidActivityCursorError();
  }
};

/** An entry's metadata with the facts of its changes, and the values before and after where the reader asked for them. */
const readMetadata = (stored: Record<string, unknown> | string, withChanges: boolean | undefined) => {
  const { changes: raw, ...metadata }: Record<string, unknown> = typeof stored === "string" ? JSON.parse(stored) : stored;
  const parsed = ItemChangesSchema.safeParse(raw);
  if (!parsed.success) return { metadata };
  const { changed, ...facts } = changeFacts(parsed.data);
  return {
    metadata: { ...metadata, ...facts, changed: [...new Set([...(Array.isArray(metadata.changed) ? metadata.changed : []), ...changed])] },
    ...(withChanges ? { changes: parsed.data } : {}),
  };
};

const actorShape = (actor: SpaceActivityIdentity) => {
  if ((actor.kind === "system") !== (actor.id === null)) throw new Error("Invalid Spaces activity actor");
};

/**
 * Records one change. The changes one actor makes to an item within an hour (`bucketStartedAt`) share an entry, which
 * keeps each field's first value before and its last value after. A field that is back at its first value did not
 * change, and an entry without any change left goes away. They share it only while each write starts where the last one
 * ended: once someone else, or another action, set the value in between, a new entry begins.
 */
export const record = async (
  params: {
    spaceId: string;
    itemId?: string | null;
    actor: SpaceActivityIdentity;
    action: SpaceActivityAction;
    metadata?: Record<string, unknown>;
    bucketStartedAt?: Date | null;
    occurredAt?: Date;
  },
  db: SqlExecutor = sql,
): Promise<string> => {
  actorShape(params.actor);
  const action = params.action.trim();
  if (!action || action.length > 200) throw new Error("Activity action must be between 1 and 200 characters");
  const occurredAt = params.occurredAt ?? new Date();
  // Each piece of work keeps its own row: merged into an hour's bucket, it would speak for edits it did not make.
  const bucketStartedAt = params.actor.origin ? null : (params.bucketStartedAt ?? null);
  if (bucketStartedAt && params.itemId)
    await db`
      UPDATE spaces.activity_events entry SET bucket_started_at = NULL
      WHERE entry.item_id = ${params.itemId}::uuid AND entry.actor_kind = ${params.actor.kind} AND entry.actor_id = ${params.actor.id}::uuid
        AND entry.action = ${action} AND entry.bucket_started_at = ${bucketStartedAt}
        AND (entry.space_id <> ${params.spaceId}::uuid OR EXISTS (
          SELECT 1 FROM jsonb_each(COALESCE(entry.metadata->'changes', '{}'::jsonb)) old(field, value)
          JOIN jsonb_each(${params.metadata?.changes ?? {}}::jsonb) new(field, value) USING (field)
          WHERE old.value->'to' IS DISTINCT FROM new.value->'from'
        ))
    `;
  const [row] = await db<{ id: string | number; unchanged: boolean | null }[]>`
    INSERT INTO spaces.activity_events (
      space_id, item_id, actor_kind, actor_id, action, metadata,
      bucket_started_at, created_at, last_occurred_at
    ) VALUES (
      ${params.spaceId}::uuid, ${params.itemId ?? null}::uuid, ${params.actor.kind}, ${params.actor.id}::uuid,
      ${action}, ${{ ...params.metadata, ...(params.actor.origin ? { origin: params.actor.origin } : {}) }}::jsonb, ${bucketStartedAt}, ${occurredAt}, ${occurredAt}
    )
    ON CONFLICT (item_id, actor_kind, actor_id, action, bucket_started_at)
      WHERE bucket_started_at IS NOT NULL
    DO UPDATE SET
      metadata = spaces.activity_events.metadata || EXCLUDED.metadata || CASE
        WHEN EXCLUDED.metadata ? 'changed' THEN jsonb_build_object('changed', (
          SELECT COALESCE(jsonb_agg(DISTINCT field), '[]'::jsonb) FROM jsonb_array_elements(
            COALESCE(spaces.activity_events.metadata->'changed', '[]'::jsonb) || (EXCLUDED.metadata->'changed')
          ) field
        )) ELSE '{}'::jsonb END || CASE
        WHEN EXCLUDED.metadata ? 'changes' THEN jsonb_build_object('changes', (
          SELECT COALESCE(jsonb_object_agg(field, jsonb_build_object('from', before, 'to', after)), '{}'::jsonb) FROM (
            SELECT field, COALESCE(old.value->'from', new.value->'from') AS before, COALESCE(new.value->'to', old.value->'to') AS after
            FROM jsonb_each(COALESCE(spaces.activity_events.metadata->'changes', '{}'::jsonb)) old(field, value)
            FULL JOIN jsonb_each(EXCLUDED.metadata->'changes') new(field, value) USING (field)
          ) merged WHERE before IS DISTINCT FROM after
        )) ELSE '{}'::jsonb END,
      occurrence_count = spaces.activity_events.occurrence_count + 1,
      last_occurred_at = GREATEST(spaces.activity_events.last_occurred_at, EXCLUDED.last_occurred_at)
    RETURNING id, metadata->'changes' = '{}'::jsonb AND COALESCE(metadata->'changed', '[]'::jsonb) = '[]'::jsonb AS unchanged
  `;
  if (!row) throw new Error("Failed to record Spaces activity");
  if (bucketStartedAt && row.unchanged) await db`DELETE FROM spaces.activity_events WHERE id = ${row.id}`;
  return String(row.id);
};

export const list = async (params: {
  subject: AccessSubject;
  spaceId?: string | null;
  itemId?: string | null;
  cursor?: string;
  limit?: number;
  timeline?: boolean;
  before?: string;
  after?: string;
  /** The Spaces the subject reaches, when the request resolved them already. */
  spaceIds?: ReachableSpaceIds;
  /** Also reads the value before and after of each change. */
  changes?: boolean;
  /** The language of the names. */
  /** The language of the names in the entries. */
  locale: string;
}): Promise<SpaceActivityPage> => {
  const cursor = decodeActivityCursor(params.cursor);
  const limit = Math.min(Math.max(params.limit ?? 30, 1), 100);
  // A read across Spaces filters by the reachable ids, so it stays on idx_spaces_activity_space;
  // a read of one Space or task checks the grants of the rows it already narrowed to.
  const narrowed = Boolean(params.spaceId || params.itemId);
  const spaceIds = params.spaceIds ?? (narrowed ? null : await listReachableSpaceIds(params.subject));
  const reachable = spaceIds
    ? sql`activity.space_id = ANY(${toPgUuidArray(reachableIdsForSql(spaceIds))}::uuid[])`
    : sql`EXISTS (
      SELECT 1 FROM spaces.space_access sa JOIN auth.access a ON a.id = sa.access_id
      WHERE sa.space_id = activity.space_id AND a.permission <> 'none' AND ${buildSpacePrincipalCondition(params.subject)}
    )`;
  const rows = await sql<ActivityRow[]>`
    SELECT activity.id, activity.space_id, space.short_id AS space_short_id, space.name AS space_name,
      space.color AS space_color, activity.item_id, item.short_id AS item_short_id,
      CASE WHEN item.starts_at IS NOT NULL AND item.ends_at IS NOT NULL THEN 'event' ELSE 'task' END AS item_kind,
      COALESCE(item.title, activity.metadata->>'itemTitle') AS item_title,
      activity.actor_kind, activity.actor_id,
      activity.action, activity.metadata,
      activity.occurrence_count, activity.created_at, activity.last_occurred_at, activity.last_occurred_at::text AS cursor_at
    FROM spaces.activity_events activity
    JOIN spaces.spaces space ON space.id = activity.space_id
    LEFT JOIN spaces.items item ON item.id = activity.item_id
    WHERE ${reachable}
      AND (${!params.timeline} OR (item.id IS NOT NULL AND item.space_id = activity.space_id AND activity.action NOT LIKE 'comment.%'))
      AND (${params.before ?? null}::timestamptz IS NULL OR activity.last_occurred_at < ${params.before ?? null}::timestamptz)
      AND (${params.after ?? null}::timestamptz IS NULL OR activity.last_occurred_at > ${params.after ?? null}::timestamptz)
      AND (${params.spaceId ?? null}::uuid IS NULL OR activity.space_id = ${params.spaceId ?? null}::uuid)
      AND (${params.itemId ?? null}::uuid IS NULL OR activity.item_id = ${params.itemId ?? null}::uuid)
      AND (${cursor?.lastOccurredAt ?? null}::timestamptz IS NULL OR (activity.last_occurred_at, activity.id) < (${cursor?.lastOccurredAt ?? null}::timestamptz, ${cursor?.id ?? null}::bigint))
    ORDER BY activity.last_occurred_at DESC, activity.id DESC
    LIMIT ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const shown = rows.slice(0, limit).map((row) => {
    const { metadata: stored, ...changes } = readMetadata(row.metadata, params.changes);
    const metadata: Record<string, unknown> = stored;
    const from = WorkActorSchema.safeParse(metadata.from);
    return { row, metadata, changes, from: from.success ? from.data : null };
  });
  // One read names everyone: who acted, and whom a take-over took the task from.
  const names = await nameAccounts(
    shown.flatMap(({ row, from }) => [
      row.actor_kind !== "system" && row.actor_id ? { kind: row.actor_kind, id: row.actor_id } : null,
      from,
    ]),
    params.locale,
  );
  const items = shown.map(({ row, metadata, changes, from }, index): SpaceActivityEvent => {
    const actor = names[index * 2];
    const holder = names[index * 2 + 1];
    // An entry from before keeps the name it stored once nobody knows its account any more.
    const fromName = from && holder && (holder.known || typeof metadata.fromName !== "string") ? holder.label : metadata.fromName;
    return {
      id: String(row.id),
      ...(params.timeline ? { cursor: encodeCursor({ id: String(row.id), lastOccurredAt: row.cursor_at }) } : {}),
      space: { id: row.space_id, shortId: row.space_short_id, name: row.space_name, color: row.space_color },
      item:
        row.item_id && row.item_short_id && row.item_title
          ? { id: row.item_id, shortId: row.item_short_id, title: row.item_title, kind: row.item_kind }
          : null,
      actor: {
        kind: row.actor_kind,
        id: row.actor_id,
        displayName: actor?.label ?? "System",
        avatarHash: actor?.avatarHash ?? null,
        gone: actor?.gone ?? false,
      },
      action: row.action,
      metadata: from ? { ...metadata, fromName } : metadata,
      ...changes,
      occurrenceCount: row.occurrence_count,
      createdAt: new Date(row.created_at).toISOString(),
      lastOccurredAt: new Date(row.last_occurred_at).toISOString(),
    };
  });
  const last = rows.slice(0, limit).at(-1);
  return { items, nextCursor: hasMore && last ? encodeCursor({ id: String(last.id), lastOccurredAt: last.cursor_at }) : null };
};

/** The names of everyone these entries assigned or removed, in one read, also of deleted accounts; who is unknown is absent. */
export const assigneeNames = async (events: readonly SpaceActivityEvent[], locale: string): Promise<Map<string, string>> => {
  const ids = [
    ...new Set(
      events.flatMap(({ changes }) => {
        if (!changes?.assignees) return [];
        const { added, removed } = listDifference(changes.assignees, (id) => id);
        return [...added, ...removed];
      }),
    ),
  ];
  // An entry keeps the bare ID, which only one of the two directories knows.
  const named = await nameAccounts(
    ids.flatMap((id): SpaceAccount[] => [
      { kind: "user", id },
      { kind: "service_account", id },
    ]),
    locale,
  );
  return new Map(
    ids.flatMap((id, index) => named.slice(index * 2, index * 2 + 2).flatMap((name) => (name?.known ? [[id, name.label]] : []))),
  );
};
