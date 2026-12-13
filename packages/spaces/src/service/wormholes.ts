import { sql } from "@k2b/cloud";
import { authorizedId, createPermissionContext, listUsersWithAccess } from "@k2b/cloud/server";
import { toPgUuidArray } from "@k2b/cloud/services";
import type {
  CreateWormhole,
  MutationResult,
  SpaceWormhole,
  SpaceWormholeDestination,
  SpaceWormholeTarget,
  UpdateWormhole,
  WormholeTransferResult,
} from "@/contracts";
import { itemEventState, publishItemEvent, publishItemUpdated } from "../app-events";
import { withShortId } from "../lib/short-id";
import { type SpaceRequest, spaceFacts, spaceRule } from "../permissions";
import type { SpaceActivityIdentity } from "./activity";
import * as columns from "./columns";
import { publishDependentsChange } from "./item-dependencies";
import { get as getItem, listServiceAccountsWithAccess } from "./items";
import { publishSpaceChange, spacesLive } from "./live";
import { rank } from "./rank";
import * as spaces from "./spaces";
import * as taskWork from "./task-work";

export type WormholeActor = SpaceRequest;

type DbWormhole = {
  id: string;
  source_space_id: string;
  target_column_id: string;
  color: string;
  rank: string;
  created_at: Date;
  updated_at: Date;
  target_space_id: string;
  target_space_name: string;
  target_space_color: string;
  target_column_name: string;
  target_column_is_done: boolean;
};

const targetFromRow = (row: DbWormhole): SpaceWormholeTarget => ({
  spaceId: row.target_space_id,
  spaceName: row.target_space_name,
  spaceColor: row.target_space_color,
  columnId: row.target_column_id,
  columnName: row.target_column_name,
  columnIsDone: row.target_column_is_done,
});

const mapWormhole = (row: DbWormhole, includeTarget = true): SpaceWormhole => ({
  id: row.id,
  sourceSpaceId: row.source_space_id,
  color: row.color,
  rank: row.rank,
  target: includeTarget ? targetFromRow(row) : null,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const denied = <T>(): MutationResult<T> => ({ ok: false, error: "Access denied", status: 403 });

const listRows = async (sourceSpaceId: string): Promise<DbWormhole[]> =>
  sql<DbWormhole[]>`
    SELECT
      w.id,
      w.source_space_id,
      w.target_column_id,
      w.color,
      w.rank::text AS rank,
      w.created_at,
      w.updated_at,
      target.id AS target_space_id,
      target.name AS target_space_name,
      target.color AS target_space_color,
      c.name AS target_column_name,
      c.is_done AS target_column_is_done
    FROM spaces.wormholes w
    JOIN spaces.columns c ON c.id = w.target_column_id
    JOIN spaces.spaces target ON target.id = c.space_id
    WHERE w.source_space_id = ${sourceSpaceId}::uuid
    ORDER BY w.rank, w.id
  `;

const getRow = async (params: { sourceSpaceId: string; id: string }): Promise<DbWormhole | null> => {
  const rows = await listRows(params.sourceSpaceId);
  return rows.find((row) => row.id === params.id) ?? null;
};

/** Wormholes shown as actions are filtered by the actor's current write access to both sides. */
export const listUsable = async (params: { sourceSpaceId: string; actor: WormholeActor }): Promise<SpaceWormhole[]> => {
  const sourceAccess = await params.actor.permissions.require(spaceRule, params.sourceSpaceId, "write");
  if (!sourceAccess.ok) return [];
  const sourceSpaceId = authorizedId(sourceAccess.data, spaceRule, "write");
  const rows = await listRows(sourceSpaceId);
  await params.actor.permissions.factsMany(
    spaceFacts,
    rows.map((row) => row.target_space_id),
  );
  const visible = await Promise.all(
    rows.map(async (row) =>
      (await params.actor.permissions.require(spaceRule, row.target_space_id, "write")).ok ? mapWormhole(row) : null,
    ),
  );
  return visible.filter((wormhole): wormhole is SpaceWormhole => wormhole !== null);
};

/** Source admins can always remove stale links, but target details stay hidden without target admin access. */
export const listConfigured = async (params: { sourceSpaceId: string; actor: WormholeActor }): Promise<MutationResult<SpaceWormhole[]>> => {
  const sourceAccess = await params.actor.permissions.require(spaceRule, params.sourceSpaceId, "admin");
  if (!sourceAccess.ok) return denied();
  const sourceSpaceId = authorizedId(sourceAccess.data, spaceRule, "admin");
  const rows = await listRows(sourceSpaceId);
  await params.actor.permissions.factsMany(
    spaceFacts,
    rows.map((row) => row.target_space_id),
  );
  const items = await Promise.all(
    rows.map(async (row) => mapWormhole(row, (await params.actor.permissions.require(spaceRule, row.target_space_id, "admin")).ok)),
  );
  return { ok: true, data: items };
};

/** How many destinations one read returns unless it asks for fewer or more (at most 50). */
export const WORMHOLE_DESTINATION_PAGE = 20;

/**
 * The other Spaces the actor administers, with their columns, as a wormhole may lead there: the first `limit` by name,
 * those whose name or description holds `query`, or the ones `spaceShortIds` names (an edited wormhole's own). The
 * read is bounded: one page of Spaces and the columns of that page, whatever the actor administers.
 */
export const listDestinations = async (params: {
  sourceSpaceId: string;
  actor: WormholeActor;
  query?: string;
  spaceShortIds?: string[];
  limit?: number;
}): Promise<MutationResult<SpaceWormholeDestination[]>> => {
  const sourceAccess = await params.actor.permissions.require(spaceRule, params.sourceSpaceId, "admin");
  if (!sourceAccess.ok) return denied();
  const sourceSpaceId = authorizedId(sourceAccess.data, spaceRule, "admin");
  if (params.actor.authority.actor.kind === "service_account" && params.actor.authority.actor.serviceAccount.kind === "resource_bound")
    return { ok: true, data: [] };
  const limit = params.limit ?? WORMHOLE_DESTINATION_PAGE;
  // One more than asked, as the source Space itself may stand among them; one statement, no count (the settings page
  // reads it on its first view).
  const found = await spaces.list({
    subject: params.actor.authority.accessSubject,
    requiredLevel: "admin",
    query: params.query,
    shortIds: params.spaceShortIds,
    limit: limit + 1,
  });
  const available = found.filter((space) => space.id !== sourceSpaceId).slice(0, limit);
  const destinationColumns = Map.groupBy(await columns.listForSpaces(available.map((space) => space.id)), (column) => column.spaceId);
  const destinations = available.map((space) => ({
    spaceId: space.id,
    spaceName: space.name,
    spaceColor: space.color,
    columns: destinationColumns.get(space.id) ?? [],
  }));
  return { ok: true, data: destinations.filter((destination) => destination.columns.length > 0) };
};

const resolveTargetColumn = async (targetColumnId: string) => {
  const column = await columns.get({ id: targetColumnId });
  return column ? { column, targetSpaceId: column.spaceId } : null;
};

export const create = async (params: {
  sourceSpaceId: string;
  data: CreateWormhole;
  actor: WormholeActor;
}): Promise<MutationResult<SpaceWormhole>> => {
  const sourceAccess = await params.actor.permissions.require(spaceRule, params.sourceSpaceId, "admin");
  if (!sourceAccess.ok) return denied();
  const sourceSpaceId = authorizedId(sourceAccess.data, spaceRule, "admin");
  const target = await resolveTargetColumn(params.data.targetColumnId);
  if (!target) return { ok: false, error: "Destination column not found", status: 404 };
  if (target.targetSpaceId === sourceSpaceId) {
    return { ok: false, error: "A wormhole must lead to another space", status: 400 };
  }

  const createdId = await withShortId("wormhole", (shortId) =>
    sql.begin(async (tx): Promise<string | "duplicate" | null> => {
      const [source] = await tx<{ id: string }[]>`
      SELECT id FROM spaces.spaces WHERE id = ${sourceSpaceId}::uuid FOR UPDATE
    `;
      const [lockedTarget] = await tx<{ space_id: string }[]>`
      SELECT space_id FROM spaces.columns WHERE id = ${target.column.id}::uuid FOR KEY SHARE
    `;
      if (!source || !lockedTarget) return null;

      const access = await createPermissionContext(params.actor.authority, { db: tx }).requireMany(
        spaceRule,
        [source.id, lockedTarget.space_id],
        "admin",
      );
      if (!access.ok) return "denied";
      const sourceId = authorizedId(access.data[0], spaceRule, "admin");
      if (authorizedId(access.data[1], spaceRule, "admin") !== target.targetSpaceId) return null;
      const [existing] = await tx<{ id: string }[]>`
      SELECT id FROM spaces.wormholes
      WHERE source_space_id = ${sourceId}::uuid
        AND target_column_id = ${target.column.id}::uuid
    `;
      if (existing) return "duplicate";

      const [maxRow] = await tx<{ max: string | null }[]>`
      SELECT MAX(rank)::text AS max FROM spaces.wormholes WHERE source_space_id = ${sourceId}::uuid
    `;
      const [created] = await tx<{ id: string }[]>`
      INSERT INTO spaces.wormholes (short_id, source_space_id, target_column_id, color, rank)
      VALUES (
        ${shortId},
        ${sourceId}::uuid,
        ${target.column.id}::uuid,
        ${params.data.color},
        ${rank.toDb(rank.next(maxRow?.max))}::bigint
      )
      RETURNING id
    `;
      if (created) await publishSpaceChange(tx, { type: "wormhole.created", spaceId: sourceId });
      return created?.id ?? null;
    }),
  );

  if (createdId === "denied") return denied();
  if (createdId === "duplicate") return { ok: false, error: "This wormhole already exists", status: 409 };
  if (!createdId) return { ok: false, error: "Could not create wormhole", status: 404 };
  const created = await getRow({ sourceSpaceId, id: createdId });
  if (!created) return { ok: false, error: "Could not load created wormhole", status: 500 };
  spacesLive.wake();
  return { ok: true, data: mapWormhole(created) };
};

export const update = async (params: {
  sourceSpaceId: string;
  id: string;
  data: UpdateWormhole;
  actor: WormholeActor;
}): Promise<MutationResult<SpaceWormhole>> => {
  const { actor, id } = params;
  const { targetColumnId: requestedColumnId, color } = params.data;
  const authority = structuredClone(actor.authority);
  const sourceAccess = await actor.permissions.require(spaceRule, params.sourceSpaceId, "admin");
  if (!sourceAccess.ok) return denied();
  const sourceSpaceId = authorizedId(sourceAccess.data, spaceRule, "admin");
  const existing = await getRow({ sourceSpaceId, id });
  if (!existing) return { ok: false, error: "Wormhole not found", status: 404 };

  const targetColumnId = requestedColumnId ?? existing.target_column_id;
  const target = await resolveTargetColumn(targetColumnId);
  if (!target) return { ok: false, error: "Destination column not found", status: 404 };
  if (target.targetSpaceId === sourceSpaceId) {
    return { ok: false, error: "A wormhole must lead to another space", status: 400 };
  }

  const updatedId = await sql.begin(async (tx): Promise<string | "duplicate" | null> => {
    const [source] = await tx<{ id: string }[]>`
      SELECT id FROM spaces.spaces WHERE id = ${sourceSpaceId}::uuid FOR UPDATE
    `;
    if (!source) return null;
    const [lockedTarget] = await tx<{ space_id: string }[]>`
      SELECT space_id FROM spaces.columns WHERE id = ${targetColumnId}::uuid FOR KEY SHARE
    `;
    if (!lockedTarget) return null;
    const [locked] = await tx<{ id: string }[]>`
      SELECT id FROM spaces.wormholes
      WHERE id = ${existing.id}::uuid AND source_space_id = ${sourceSpaceId}::uuid
      FOR UPDATE
    `;
    if (!locked) return null;
    const access = await createPermissionContext(authority, { db: tx }).requireMany(spaceRule, [source.id, lockedTarget.space_id], "admin");
    if (!access.ok) return "denied";
    const sourceId = authorizedId(access.data[0], spaceRule, "admin");
    if (authorizedId(access.data[1], spaceRule, "admin") !== target.targetSpaceId) return null;
    const [duplicate] = await tx<{ id: string }[]>`
      SELECT id FROM spaces.wormholes
      WHERE source_space_id = ${sourceId}::uuid
        AND target_column_id = ${targetColumnId}::uuid
        AND id <> ${existing.id}::uuid
    `;
    if (duplicate) return "duplicate";
    const [updated] = await tx<{ id: string }[]>`
      UPDATE spaces.wormholes
      SET target_column_id = ${targetColumnId}::uuid,
          color = ${color ?? existing.color},
          updated_at = now()
      WHERE id = ${existing.id}::uuid AND source_space_id = ${sourceId}::uuid
      RETURNING id
    `;
    if (updated) await publishSpaceChange(tx, { type: "wormhole.updated", spaceId: sourceId });
    return updated?.id ?? null;
  });

  if (updatedId === "denied") return denied();
  if (updatedId === "duplicate") return { ok: false, error: "This wormhole already exists", status: 409 };
  if (!updatedId) return { ok: false, error: "Wormhole not found", status: 404 };
  const updated = await getRow({ sourceSpaceId, id: updatedId });
  if (!updated) return { ok: false, error: "Could not load updated wormhole", status: 500 };
  spacesLive.wake();
  return { ok: true, data: mapWormhole(updated) };
};

export const reorder = async (params: {
  sourceSpaceId: string;
  wormholeIds: string[];
  actor: WormholeActor;
}): Promise<MutationResult<void>> => {
  const requestedId = params.sourceSpaceId;
  const wormholeIds = [...params.wormholeIds];
  const reordered = await sql.begin(async (tx) => {
    const rows = await tx<{ id: string }[]>`
      SELECT id FROM spaces.wormholes
      WHERE source_space_id = ${requestedId}::uuid
      ORDER BY rank, id
      FOR UPDATE
    `;
    const access = await createPermissionContext(params.actor.authority, { db: tx }).require(spaceRule, requestedId, "admin");
    if (!access.ok) return "denied";
    const sourceSpaceId = authorizedId(access.data, spaceRule, "admin");
    const uniqueIds = new Set(wormholeIds);
    if (uniqueIds.size !== wormholeIds.length) {
      return "duplicate";
    }

    if (rows.length !== wormholeIds.length || rows.some((row) => !uniqueIds.has(row.id))) return false;
    for (let index = 0; index < wormholeIds.length; index += 1) {
      await tx`
        UPDATE spaces.wormholes
        SET rank = ${rank.toDb(rank.atIndex(index))}::bigint, updated_at = now()
        WHERE id = ${wormholeIds[index]}::uuid AND source_space_id = ${sourceSpaceId}::uuid
      `;
    }
    await publishSpaceChange(tx, { type: "wormhole.updated", spaceId: sourceSpaceId });
    return true;
  });
  if (reordered === "duplicate") return { ok: false, error: "Wormhole order contains duplicates", status: 400 };
  if (reordered === "denied") return denied();
  if (!reordered) return { ok: false, error: "Wormhole order must include every configured wormhole", status: 400 };
  spacesLive.wake();
  return { ok: true, data: undefined };
};

export const remove = async (params: { sourceSpaceId: string; id: string; actor: WormholeActor }): Promise<MutationResult<void>> => {
  const { sourceSpaceId: requestedId, id, actor } = params;
  const deleted = await sql.begin(async (tx) => {
    const [locked] = await tx<{ id: string; source_space_id: string }[]>`
      SELECT id, source_space_id FROM spaces.wormholes
      WHERE id = ${id}::uuid AND source_space_id = ${requestedId}::uuid FOR UPDATE
    `;
    const access = await createPermissionContext(actor.authority, { db: tx }).require(
      spaceRule,
      locked?.source_space_id ?? requestedId,
      "admin",
    );
    if (!access.ok) return "denied";
    const sourceSpaceId = authorizedId(access.data, spaceRule, "admin");
    if (!locked) return false;
    const result = await tx`
      DELETE FROM spaces.wormholes
      WHERE id = ${locked.id}::uuid AND source_space_id = ${sourceSpaceId}::uuid
    `;
    if (result.count > 0) await publishSpaceChange(tx, { type: "wormhole.deleted", spaceId: sourceSpaceId });
    return result.count > 0;
  });
  if (deleted === "denied") return denied();
  if (!deleted) return { ok: false, error: "Wormhole not found", status: 404 };
  spacesLive.wake();
  return { ok: true, data: undefined };
};

/**
 * Moves an item into the wormhole's destination. The item leaves the Space whose grants backed its claim, so a
 * transfer ends the claim and is guarded like completion: the holder names it with `claimId`, and anyone else takes
 * it over with `force` and the exact claim they saw.
 */
export const transfer = async (params: {
  sourceSpaceId: string;
  itemId: string;
  wormholeId: string;
  actor: WormholeActor;
  /** Who acts, as task work and activity record it. */
  workActor?: SpaceActivityIdentity;
  claimId?: string;
  force?: boolean;
}): Promise<MutationResult<WormholeTransferResult>> => {
  params = { ...params };
  const sourceAccess = await params.actor.permissions.require(spaceRule, params.sourceSpaceId, "write");
  if (!sourceAccess.ok) return denied();
  const sourceSpaceId = authorizedId(sourceAccess.data, spaceRule, "write");
  const wormhole = await getRow({ sourceSpaceId, id: params.wormholeId });
  if (!wormhole) return { ok: false, error: "Wormhole not found", status: 404 };
  const targetAccess = await params.actor.permissions.require(spaceRule, wormhole.target_space_id, "write");
  if (!targetAccess.ok) return denied();
  const expectedTargetId = authorizedId(targetAccess.data, spaceRule, "write");
  const workActor = params.workActor ?? { kind: "system", id: null };

  type TransferRow = { id: string; removed_tag_count: number; removed_assignee_count: number; removed_dependency_count: number };
  type ClaimRefusal = Extract<Awaited<ReturnType<typeof taskWork.checkClaim>>, { ok: false }>;
  const transferred = await sql.begin(async (tx): Promise<TransferRow | ClaimRefusal | "recurring" | "changed" | "denied" | null> => {
    const [locked] = await tx<
      {
        id: string;
        title: string;
        target_column_id: string;
        target_space_id: string;
        target_is_done: boolean;
        completed_at: Date | null;
        recurrence_rrule: string | null;
        recurring_event_id: string | null;
      }[]
    >`
      SELECT
        i.id,
        i.title,
        i.completed_at,
        w.target_column_id,
        c.space_id AS target_space_id,
        c.is_done AS target_is_done,
        i.recurrence_rrule,
        i.recurring_event_id
      FROM spaces.items i
      JOIN spaces.wormholes w
        ON w.id = ${params.wormholeId}::uuid
       AND w.source_space_id = ${sourceSpaceId}::uuid
      JOIN spaces.columns c ON c.id = w.target_column_id
      WHERE i.id = ${params.itemId}::uuid
        AND i.space_id = ${sourceSpaceId}::uuid
      FOR UPDATE OF i, w, c
    `;
    if (!locked) return null;
    if (locked.target_column_id !== wormhole.target_column_id || locked.target_space_id !== expectedTargetId) return "changed";

    // Repeat authorization inside the transfer transaction so a stale page or
    // preflight result cannot authorize the actual cross-space write.
    const grants = await createPermissionContext(params.actor.authority, { db: tx }).requireMany(
      spaceRule,
      [sourceSpaceId, locked.target_space_id],
      "write",
    );
    if (!grants.ok) return "denied";
    const sourceId = authorizedId(grants.data[0], spaceRule, "write");
    const targetId = authorizedId(grants.data[1], spaceRule, "write");
    if (locked.recurrence_rrule || locked.recurring_event_id) return "recurring";
    const claim = await taskWork.checkClaim(params.itemId, workActor, params.claimId, tx, params.force);
    if (!claim.ok) return claim;

    const eventBefore = await itemEventState(tx, params.itemId);
    const [tagCount] = await tx<{ count: number }[]>`
      SELECT COUNT(*)::int AS count FROM spaces.item_tags WHERE item_id = ${params.itemId}::uuid
    `;
    const assigneeRows = await tx<{ user_id: string | null; service_account_id: string | null }[]>`
      SELECT user_id, service_account_id FROM spaces.item_assignees WHERE item_id = ${params.itemId}::uuid
    `;
    const accessRows = await tx<{ access_id: string }[]>`
      SELECT access_id FROM spaces.space_access WHERE space_id = ${targetId}::uuid
    `;
    // Broad access preserves existing people only. Machine accounts need an eligible direct or local-group grant.
    const [broadAccess] = await tx<{ allowed: boolean }[]>`
      SELECT EXISTS (
        SELECT 1
        FROM spaces.space_access sa
        JOIN auth.access a ON a.id = sa.access_id
        WHERE sa.space_id = ${targetId}::uuid
          AND a.permission IN ('read'::auth.permission_level, 'write'::auth.permission_level, 'admin'::auth.permission_level)
          AND (
            a.authenticated_only = true
            OR (
              a.user_id IS NULL
              AND a.group_id IS NULL
              AND a.service_account_id IS NULL
              AND a.authenticated_only = false
            )
          )
      ) AS allowed
    `;
    const userIds = assigneeRows.flatMap((row) => (row.user_id ? [row.user_id] : []));
    const accountIds = assigneeRows.flatMap((row) => (row.service_account_id ? [row.service_account_id] : []));
    const validAccountIds = (
      await listServiceAccountsWithAccess({
        spaceId: targetId,
        ids: accountIds,
        limit: accountIds.length,
        db: tx,
      })
    ).map((account) => account.id);
    const validUserIds = broadAccess?.allowed
      ? userIds
      : (
          await listUsersWithAccess({
            accessIds: accessRows.map((row) => row.access_id),
            userIds,
            limit: Math.max(assigneeRows.length, 1),
            db: tx,
          })
        ).map((user) => user.id);

    await tx`DELETE FROM spaces.item_tags WHERE item_id = ${params.itemId}::uuid`;
    const removedAssignees = await tx`
      DELETE FROM spaces.item_assignees
      WHERE item_id = ${params.itemId}::uuid
        AND ((user_id IS NOT NULL AND user_id <> ALL(${toPgUuidArray(validUserIds)}::uuid[]))
          OR (service_account_id IS NOT NULL AND service_account_id <> ALL(${toPgUuidArray(validAccountIds)}::uuid[])))
    `;
    await publishDependentsChange(tx, { spaceId: sourceId, blockerItemId: params.itemId });
    const removedDependencies = await tx`
      DELETE FROM spaces.item_dependencies
      WHERE item_id = ${params.itemId}::uuid
         OR blocker_item_id = ${params.itemId}::uuid
    `;

    const [minRow] = await tx<{ min: string | null }[]>`
      SELECT MIN(rank)::text AS min
      FROM spaces.items
      WHERE column_id = ${locked.target_column_id}::uuid
        AND id <> ${params.itemId}::uuid
    `;
    const targetRank = minRow?.min ? rank.parse(minRow.min) - rank.step() : rank.step();
    const [updated] = await tx<{ id: string }[]>`
      UPDATE spaces.items
      SET space_id = ${targetId}::uuid,
          column_id = ${locked.target_column_id}::uuid,
          rank = ${rank.toDb(targetRank)}::bigint,
          completed_at = CASE
            WHEN ${locked.target_is_done} THEN COALESCE(completed_at, now())
            ELSE NULL
          END,
          updated_at = now()
      WHERE id = ${params.itemId}::uuid AND space_id = ${sourceId}::uuid
      RETURNING id
    `;
    if (!updated) return null;
    await taskWork.finish(params.itemId, undefined, undefined, workActor, tx);
    // The previous holder had access to the source Space, so the take-over is recorded there.
    if (claim.data)
      await taskWork.recordTakeOver(
        { spaceId: sourceId, itemId: params.itemId, itemTitle: locked.title, actor: workActor, claim: claim.data },
        tx,
      );
    await publishItemUpdated(tx, params.itemId, eventBefore);
    if (locked.target_is_done && locked.completed_at === null) {
      await publishItemEvent(tx, "item.completed", updated.id, targetId);
    }
    // Each Space's readers learn only that the item left or arrived.
    await publishSpaceChange(tx, { type: "item.transferred", spaceId: sourceId, itemId: updated.id });
    await publishSpaceChange(tx, { type: "item.transferred", spaceId: targetId, itemId: updated.id });
    return {
      id: updated.id,
      removed_tag_count: tagCount?.count ?? 0,
      removed_assignee_count: removedAssignees.count,
      removed_dependency_count: removedDependencies.count,
    };
  });

  if (transferred && typeof transferred === "object" && "ok" in transferred) return transferred;
  if (transferred === "changed") return { ok: false, error: "Wormhole destination changed; try again", status: 409 };
  if (transferred === "denied") return denied();
  if (transferred === "recurring") {
    return { ok: false, error: "Recurring items cannot move through wormholes", status: 400 };
  }
  if (!transferred) return { ok: false, error: "Item or wormhole not found", status: 404 };
  const item = await getItem({ id: transferred.id });
  if (!item) return { ok: false, error: "Could not load transferred item", status: 500 };

  spacesLive.wake();
  return {
    ok: true,
    data: {
      item,
      destination: targetFromRow(wormhole),
      removedTagCount: transferred.removed_tag_count,
      removedAssigneeCount: transferred.removed_assignee_count,
      removedDependencyCount: transferred.removed_dependency_count,
    },
  };
};
