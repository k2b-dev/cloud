import { sql } from "@k2b/cloud";
import { authorizedId, type RequestAuthority } from "@k2b/cloud/server";
import { itemEventState, publishItemUpdated } from "../app-events";
import type { MutationResult } from "../contracts";
import { spacePermissions, spaceRule } from "../permissions";
import {
  ClaimTaskSchema,
  type TaskWork,
  TaskWorkSchema,
  type WorkActor,
  WorkActorSchema,
  WorkClaimSchema,
  WorkTextSchema,
} from "../work-contracts";
import * as activity from "./activity";
import { publishSpaceChange, spacesLive } from "./live";
import { holderCountsSql, holderOf, holderSql, type SpaceAccount, sameHolder } from "./people";

type Db = typeof sql;
const empty = (): TaskWork => ({ claim: null, progress: null, result: null });

/** Who holds a claim, for a query of `spaces.task_work tw`: whom the account that took it works for. */
export const claimHolder = () => sql`${holderSql(sql`(tw.claim->'actor'->>'kind')`, sql`(tw.claim->'actor'->>'id')::uuid`)} holder`;

/**
 * The claim counts only while its holder does. It stays stored, so an account that is enabled again still holds the
 * task, unless somebody took it or took the account off it.
 */
export const read = async (itemId: string, db: Db = sql): Promise<TaskWork> => {
  const [row] = await db<{ claim: unknown; progress: unknown; result: unknown }[]>`
    SELECT CASE WHEN ${holderCountsSql()} THEN tw.claim END AS claim, tw.progress, tw.result
    FROM spaces.task_work tw CROSS JOIN ${claimHolder()}
    WHERE tw.item_id = ${itemId}::uuid
  `;
  return row ? TaskWorkSchema.parse(row) : empty();
};

type WorkClaim = NonNullable<TaskWork["claim"]>;

/**
 * The stored claim and whether it counts, from one read, for a change that depends on both: `idle` is a claim whose
 * holder does not work now. Two reads could find neither of them while the account is enabled in between.
 */
export const readClaim = async (itemId: string, db: Db): Promise<{ claim: WorkClaim | null; idle: WorkClaim | null }> => {
  const [row] = await db<{ claim: unknown; counts: boolean }[]>`
    SELECT tw.claim, ${holderCountsSql()} AS counts FROM spaces.task_work tw CROSS JOIN ${claimHolder()}
    WHERE tw.item_id = ${itemId}::uuid AND tw.claim IS NOT NULL
  `;
  if (!row) return { claim: null, idle: null };
  const stored = WorkClaimSchema.parse(row.claim);
  return row.counts ? { claim: stored, idle: null } : { claim: null, idle: stored };
};

const accountOf = ({ kind, id }: activity.SpaceActivityIdentity): SpaceAccount | null =>
  kind === "system" || id === null ? null : { kind, id };

/** A person and the programs with all their rights hold a claim together, also after the key that took it has ended. */
const heldBy = async (claim: WorkClaim, actor: activity.SpaceActivityIdentity, db: Db) => {
  const account = accountOf(actor);
  return account !== null && (await sameHolder(account, claim.actor, db));
};

/** The assignments that stand for whoever holds the claim: whom the account works for, and the account itself. */
const holderAssignments = async (claim: WorkClaim, db: Db): Promise<SpaceAccount[]> => [await holderOf(claim.actor, db), claim.actor];

/** Whether a change of the assignees removes whoever holds the claim. One that does not count ends with it too, or it would come back with its account. */
export const unassignsHolder = async (claim: WorkClaim, before: readonly SpaceAccount[], after: readonly SpaceAccount[], db: Db) => {
  const holders = await holderAssignments(claim, db);
  const holds = (assignee: SpaceAccount) => holders.some((holder) => holder.kind === assignee.kind && holder.id === assignee.id);
  return before.some(holds) && !after.some(holds);
};

/** Why a stored claim does not count, and since when, where that is known. */
export type IdleClaim = { claim: WorkClaim; reason: "disabled" | "waiting" | "deleted"; since: Date | null };

export const readIdleClaim = async (itemId: string, db: Db = sql): Promise<IdleClaim | null> => {
  const [row] = await db<{ claim: unknown; reason: IdleClaim["reason"]; since: Date | null }[]>`
    SELECT tw.claim, COALESCE(live.status, 'deleted') AS reason, gone.deleted_at AS since
    FROM spaces.task_work tw CROSS JOIN ${claimHolder()}
    LEFT JOIN auth.service_accounts live ON holder.kind = 'service_account' AND live.id = holder.id
    LEFT JOIN auth.deleted_service_accounts gone ON live.id IS NULL AND holder.kind = 'service_account' AND gone.id = holder.id
    WHERE tw.item_id = ${itemId}::uuid AND tw.claim IS NOT NULL AND NOT ${holderCountsSql()}
  `;
  return row ? { ...row, claim: WorkClaimSchema.parse(row.claim) } : null;
};

const claimed = {
  ok: false,
  error: "Task is claimed; release its current claim before changing ownership or completing it",
  status: 409,
} as const;

/**
 * Caller holds the item row lock. The claim ID coordinates sessions sharing an actor. Claims coordinate work and do
 * not lock it: with `force`, any writer takes over the exact claim it observed, and the result names the claim taken
 * over from another account so the caller can record it. A forced change of a task nobody holds goes ahead. A caller
 * naming a claim that is no longer the current one learns that it ended, also after someone took it over and claimed
 * the task anew.
 */
export const checkClaim = async (
  itemId: string,
  actor: activity.SpaceActivityIdentity,
  claimId?: string,
  db: Db = sql,
  force = false,
): Promise<MutationResult<WorkClaim | null>> => {
  const { claim } = await read(itemId, db);
  if (claim && force) {
    if (claim.id !== claimId) return { ok: false, error: "Task claim changed; read its current state before taking it over", status: 409 };
    return { ok: true, data: (await heldBy(claim, actor, db)) ? null : claim };
  }
  if (claimId && !force && claim?.id !== claimId) return { ok: false, error: "Task claim is no longer active", status: 409 };
  if (claim && (claim.id !== claimId || !(await heldBy(claim, actor, db)))) return claimed;
  return { ok: true, data: null };
};

/** Records a take-over with the account that held the task; whoever reads the entry gets its name. */
export const recordTakeOver = async (
  params: { spaceId: string; itemId: string; itemTitle: string; actor: activity.SpaceActivityIdentity; claim: WorkClaim },
  db: Db,
) => {
  await activity.record(
    {
      spaceId: params.spaceId,
      itemId: params.itemId,
      actor: params.actor,
      action: "task.taken_over",
      metadata: { itemTitle: params.itemTitle, from: params.claim.actor },
    },
    db,
  );
};

export const finish = async (
  itemId: string,
  result: string | undefined,
  commit: string | undefined,
  actor: activity.SpaceActivityIdentity,
  db: Db,
) => {
  if (result === undefined) {
    await db`UPDATE spaces.task_work SET claim = NULL WHERE item_id = ${itemId}::uuid`;
    return;
  }
  const note = { content: result, commit: commit ?? null, actor: WorkActorSchema.parse(actor), at: new Date().toISOString() };
  await db`
    INSERT INTO spaces.task_work (item_id, result) VALUES (${itemId}::uuid, ${note}::jsonb)
    ON CONFLICT (item_id) DO UPDATE SET claim = NULL, result = EXCLUDED.result
  `;
};

export const change = async (params: {
  itemId: string;
  spaceId: string;
  actor: WorkActor;
  authority: RequestAuthority;
  force?: boolean;
  operation: "claim" | "release" | "progress";
  claimId?: string;
  content?: string;
}): Promise<MutationResult<TaskWork>> => {
  params = { ...params };
  const result = await sql.begin(async (tx): Promise<MutationResult<TaskWork>> => {
    // Same lock order as task completion/dependency edits.
    await tx`SELECT pg_advisory_xact_lock(hashtext('spaces.item-dependencies'), hashtext(${params.spaceId}))`;
    const [item] = await tx<{ space_id: string; title: string; completed_at: Date | null; starts_at: Date | null; ends_at: Date | null }[]>`
      SELECT space_id, title, completed_at, starts_at, ends_at FROM spaces.items
      WHERE id = ${params.itemId}::uuid AND space_id = ${params.spaceId}::uuid FOR UPDATE
    `;
    const grant = await spacePermissions(params.authority, { db: tx }).require(spaceRule, item?.space_id ?? params.spaceId, "write");
    if (!grant.ok) return { ok: false, error: "Access denied", status: 403 };
    if (!item) return { ok: false, error: "Task not found", status: 404 };
    const spaceId = authorizedId(grant.data, spaceRule, "write");
    WorkActorSchema.parse(params.actor);
    if (params.operation === "progress") {
      const content = WorkTextSchema.safeParse(params.content);
      if (!content.success) return { ok: false, error: content.error.issues[0]!.message, status: 400 };
      params = { ...params, content: content.data };
    } else if (!ClaimTaskSchema.safeParse({ claimId: params.claimId }).success) {
      return { ok: false, error: "A valid claim ID is required", status: 400 };
    }
    if (item.starts_at || item.ends_at) return { ok: false, error: "Work tracking is only available for tasks", status: 400 };
    const work = await read(params.itemId, tx);
    let takenOver: WorkClaim | null = null;
    if (params.operation === "claim") {
      if (!params.claimId) return { ok: false, error: "A claim ID is required", status: 400 };
      if (item.completed_at) return { ok: false, error: "Reopen the task before claiming it", status: 409 };
      const [blocked] = await tx<{ blocked: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM spaces.item_dependencies d JOIN spaces.items b ON b.id = d.blocker_item_id
          WHERE d.item_id = ${params.itemId}::uuid AND b.completed_at IS NULL) AS blocked
      `;
      if (blocked?.blocked) return { ok: false, error: "Complete all blocking tasks first", status: 409 };
      // A retry of the current claim returns it; any other claim competes with it.
      if (work.claim)
        return work.claim.id === params.claimId && (await heldBy(work.claim, params.actor, tx)) ? { ok: true, data: work } : claimed;
      work.claim = { id: params.claimId, actor: params.actor, claimedAt: new Date().toISOString() };
    } else {
      if (params.force && params.operation === "release") {
        if (!work.claim || work.claim.id !== params.claimId)
          return { ok: false, error: "Task claim changed; read its current state before releasing", status: 409 };
        if (!(await heldBy(work.claim, params.actor, tx))) takenOver = work.claim;
      } else {
        const check = await checkClaim(params.itemId, params.actor, params.claimId, tx);
        if (!check.ok) return check;
      }
      if (params.operation === "release") work.claim = null;
      else {
        if (!params.content) return { ok: false, error: "Progress content is required", status: 400 };
        work.progress = { content: params.content, actor: params.actor, at: new Date().toISOString() };
      }
    }
    const eventBefore = await itemEventState(tx, params.itemId);
    TaskWorkSchema.parse(work);
    await tx`
      INSERT INTO spaces.task_work (item_id, claim, progress) VALUES (${params.itemId}::uuid, ${work.claim}::jsonb, ${work.progress}::jsonb)
      ON CONFLICT (item_id) DO UPDATE SET progress = EXCLUDED.progress,
        claim = CASE WHEN ${params.operation} = 'progress' THEN task_work.claim ELSE EXCLUDED.claim END
    `;
    if (params.operation === "claim") {
      // The claim keeps the account that took it. Assigned is whom it works for, so the task stands under their tasks.
      const holder = await holderOf(params.actor, tx);
      await tx`
        INSERT INTO spaces.item_assignees (item_id, user_id, service_account_id)
        VALUES (${params.itemId}::uuid, ${holder.kind === "user" ? holder.id : null}::uuid, ${holder.kind === "user" ? null : holder.id}::uuid)
        ON CONFLICT DO NOTHING
      `;
    }
    if (takenOver) {
      for (const holder of await holderAssignments(takenOver, tx))
        await tx`DELETE FROM spaces.item_assignees WHERE item_id = ${params.itemId}::uuid AND (
          (${holder.kind} = 'user' AND user_id = ${holder.id}::uuid)
          OR (${holder.kind} = 'service_account' AND service_account_id = ${holder.id}::uuid)
        )`;
    }
    if (takenOver)
      await recordTakeOver({ spaceId, itemId: params.itemId, itemTitle: item.title, actor: params.actor, claim: takenOver }, tx);
    else
      await activity.record(
        {
          spaceId,
          itemId: params.itemId,
          actor: params.actor,
          action: `task.${params.operation === "claim" ? "claimed" : params.operation === "release" ? "released" : "progress"}`,
          metadata: { itemTitle: item.title, ...(params.content ? { content: params.content } : {}) },
        },
        tx,
      );
    await publishItemUpdated(tx, params.itemId, eventBefore);
    await publishSpaceChange(tx, { type: "item.updated", spaceId, itemId: params.itemId });
    return { ok: true, data: work };
  });
  if (result.ok) spacesLive.wake();
  return result;
};
