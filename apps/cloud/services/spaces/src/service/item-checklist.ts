import { sql } from "@k2b/cloud";
import { toPgUuidArray } from "@k2b/cloud/services";
import {
  type CreateTaskChecklistEntry,
  MAX_TASK_CHECKLIST_ENTRIES,
  type MutationResult,
  type SpaceTaskChecklistEntry,
  type UpdateTaskChecklistEntry,
} from "@/contracts";
import { withShortId } from "../lib/short-id";
import type { SpaceActivityAction } from "../overview-contracts";
import type { SpaceActivityIdentity } from "./activity";
import * as activity from "./activity";
import { publishSpaceChange, spacesLive } from "./live";

type ChecklistRow = {
  id: string;
  short_id: string;
  label: string;
  completed: boolean;
  created_at: Date;
  updated_at: Date;
};

type ItemContext = { space_id: string; title: string };
type SqlExecutor = typeof sql;

const mapEntry = (row: ChecklistRow): SpaceTaskChecklistEntry => ({
  id: row.short_id,
  label: row.label,
  completed: row.completed,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const getTaskContext = async (itemId: string, db: SqlExecutor = sql, lock = false): Promise<ItemContext | null> => {
  const [item] = lock
    ? await db<ItemContext[]>`
        SELECT space_id, title FROM spaces.items
        WHERE id = ${itemId} AND starts_at IS NULL AND ends_at IS NULL
        FOR UPDATE
      `
    : await db<ItemContext[]>`
        SELECT space_id, title FROM spaces.items
        WHERE id = ${itemId} AND starts_at IS NULL AND ends_at IS NULL
      `;
  return item ?? null;
};

/** Records what happened to a checklist entry in `tx`, by its words, and announces it to open pages of the Space. */
const recordChange = async (
  params: {
    itemId: string;
    context: ItemContext;
    actor: SpaceActivityIdentity;
    action: SpaceActivityAction;
    label: string;
    before?: string;
  },
  tx: SqlExecutor,
) => {
  const { label, before = label } = params;
  await activity.record(
    {
      spaceId: params.context.space_id,
      itemId: params.itemId,
      actor: params.actor,
      action: params.action,
      metadata: {
        itemTitle: params.context.title,
        entry: label,
        ...(before === label ? {} : { changes: { entry: { from: before, to: label } } }),
      },
    },
    tx,
  );
  await publishSpaceChange(tx, { type: "item.updated", spaceId: params.context.space_id, itemId: params.itemId });
};

export const list = async (params: { itemId: string }): Promise<SpaceTaskChecklistEntry[]> => {
  const rows = await sql<ChecklistRow[]>`
    SELECT entry.id, entry.short_id, entry.label, entry.completed, entry.created_at, entry.updated_at
    FROM spaces.item_checklist_entries entry
    JOIN spaces.items item ON item.id = entry.item_id
    WHERE entry.item_id = ${params.itemId}
      AND item.starts_at IS NULL
      AND item.ends_at IS NULL
    ORDER BY entry.rank, entry.id
    LIMIT ${MAX_TASK_CHECKLIST_ENTRIES}
  `;
  return rows.map(mapEntry);
};

/** Checked and total entries of each task's checklist, in one query; tasks without a checklist are absent. */
export const progress = async (params: { itemIds: readonly string[] }): Promise<Map<string, { done: number; total: number }>> => {
  if (params.itemIds.length === 0) return new Map();
  const rows = await sql<{ item_id: string; done: number; total: number }[]>`
    SELECT entry.item_id, COUNT(*) FILTER (WHERE entry.completed)::int AS done, COUNT(*)::int AS total
    FROM spaces.item_checklist_entries entry
    WHERE entry.item_id = ANY(${toPgUuidArray([...params.itemIds])}::uuid[])
    GROUP BY entry.item_id
  `;
  return new Map(rows.map((row) => [row.item_id, { done: row.done, total: row.total }]));
};

export const create = async (params: {
  itemId: string;
  data: CreateTaskChecklistEntry;
  actor: SpaceActivityIdentity;
}): Promise<MutationResult<SpaceTaskChecklistEntry>> => {
  const label = params.data.label.trim();
  const inserted = await withShortId("checklist", (shortId) =>
    sql.begin(async (tx): Promise<MutationResult<ChecklistRow>> => {
      const [context] = await tx<ItemContext[]>`
        SELECT space_id, title
        FROM spaces.items
        WHERE id = ${params.itemId}
          AND starts_at IS NULL
          AND ends_at IS NULL
        FOR UPDATE
      `;
      if (!context) return { ok: false, error: "Task not found", status: 404 };

      const [count] = await tx<{ count: number }[]>`
        SELECT COUNT(*)::int AS count
        FROM spaces.item_checklist_entries
        WHERE item_id = ${params.itemId}
      `;
      if ((count?.count ?? 0) >= MAX_TASK_CHECKLIST_ENTRIES) {
        return { ok: false, error: "Checklist limit reached", status: 409 };
      }

      const [rank] = await tx<{ value: string }[]>`
        SELECT COALESCE(MAX(rank), 0)::text AS value
        FROM spaces.item_checklist_entries
        WHERE item_id = ${params.itemId}
      `;
      const nextRank = BigInt(rank?.value ?? "0") + 1024n;
      const [row] = await tx<ChecklistRow[]>`
        INSERT INTO spaces.item_checklist_entries (short_id, item_id, label, rank, completed)
        VALUES (${shortId}, ${params.itemId}, ${label}, ${nextRank}, ${params.data.completed ?? false})
        RETURNING id, short_id, label, completed, created_at, updated_at
      `;
      if (row)
        await recordChange({ itemId: params.itemId, context, actor: params.actor, action: "checklist.created", label: row.label }, tx);
      return row ? { ok: true, data: row } : { ok: false, error: "Failed to create checklist entry", status: 500 };
    }),
  );
  if (!inserted.ok) return inserted;
  spacesLive.wake();
  return { ok: true, data: mapEntry(inserted.data) };
};

export const update = async (params: {
  itemId: string;
  id: string;
  data: UpdateTaskChecklistEntry;
  actor: SpaceActivityIdentity;
}): Promise<MutationResult<SpaceTaskChecklistEntry>> => {
  const label = params.data.label?.trim();
  const result = await sql.begin(async (tx): Promise<MutationResult<ChecklistRow>> => {
    const context = await getTaskContext(params.itemId, tx, true);
    if (!context) return { ok: false, error: "Task not found", status: 404 };
    // joined to itself, the entry also returns what it was before
    const [row] = await tx<(ChecklistRow & { label_before: string; completed_before: boolean })[]>`
      UPDATE spaces.item_checklist_entries entry
      SET label = COALESCE(${label ?? null}, entry.label),
          completed = COALESCE(${params.data.completed ?? null}, entry.completed),
          updated_at = now()
      FROM spaces.item_checklist_entries before
      WHERE entry.id = ${params.id} AND entry.item_id = ${params.itemId} AND before.id = entry.id
      RETURNING entry.id, entry.short_id, entry.label, entry.completed, entry.created_at, entry.updated_at,
        before.label AS label_before, before.completed AS completed_before
    `;
    if (!row) return { ok: false, error: "Checklist entry not found", status: 404 };
    const checked = row.completed !== row.completed_before;
    if (checked || row.label !== row.label_before)
      await recordChange(
        {
          itemId: params.itemId,
          context,
          actor: params.actor,
          action: !checked ? "checklist.updated" : row.completed ? "checklist.completed" : "checklist.reopened",
          label: row.label,
          before: row.label_before,
        },
        tx,
      );
    return { ok: true, data: row };
  });
  if (!result.ok) return result;
  spacesLive.wake();
  return { ok: true, data: mapEntry(result.data) };
};

export const remove = async (params: { itemId: string; id: string; actor: SpaceActivityIdentity }): Promise<MutationResult<void>> => {
  const result = await sql.begin(async (tx): Promise<MutationResult<void>> => {
    const context = await getTaskContext(params.itemId, tx, true);
    if (!context) return { ok: false, error: "Task not found", status: 404 };
    const [removed] = await tx<{ label: string }[]>`
      DELETE FROM spaces.item_checklist_entries WHERE id = ${params.id} AND item_id = ${params.itemId} RETURNING label
    `;
    if (!removed) return { ok: false, error: "Checklist entry not found", status: 404 };
    await recordChange({ itemId: params.itemId, context, actor: params.actor, action: "checklist.deleted", label: removed.label }, tx);
    return { ok: true, data: undefined };
  });
  if (!result.ok) return result;
  spacesLive.wake();
  return { ok: true, data: undefined };
};
