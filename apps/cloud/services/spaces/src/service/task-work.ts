import { sql } from "@k2b/cloud";
import { authorizedId, createPermissionContext, type RequestAuthority } from "@k2b/cloud/server";
import { serviceAccounts } from "@k2b/cloud/services";
import { itemEventState, publishItemUpdated } from "../app-events";
import type { MutationResult } from "../contracts";
import { spaceRule } from "../permissions";
import { ClaimTaskSchema, type TaskWork, TaskWorkSchema, type WorkActor, WorkActorSchema, WorkTextSchema } from "../work-contracts";
import * as activity from "./activity";
import { publishSpaceChange, spacesLive } from "./live";

type Db = typeof sql;
const empty = (): TaskWork => ({ claim: null, progress: null, result: null });

export const read = async (itemId: string, db: Db = sql): Promise<TaskWork> => {
  const [row] = await db<{ claim: unknown; progress: unknown; result: unknown }[]>`
    SELECT claim, progress, result FROM spaces.task_work WHERE item_id = ${itemId}::uuid
  `;
  return row ? TaskWorkSchema.parse(row) : empty();
};

type WorkClaim = NonNullable<TaskWork["claim"]>;

/** A person and the programs with all their rights hold a claim together, also after the key that took it has ended. */
const heldBy = async (claim: WorkClaim, { kind, id }: activity.SpaceActivityIdentity, db: Db) =>
  id !== null &&
  ((claim.actor.kind === kind && claim.actor.id === id) ||
    serviceAccounts.isOwnActor(await serviceAccounts.ownActors({ kind, id }, db), claim.actor.kind, claim.actor.id));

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

/** Audits a take-over with the previous holder's name at that moment, as activity keeps item titles. */
export const recordTakeOver = async (
  params: { spaceId: string; itemId: string; itemTitle: string; actor: activity.SpaceActivityIdentity; claim: WorkClaim },
  db: Db,
) => {
  const { kind, id } = params.claim.actor;
  const [holder] = await db<{ name: string | null }[]>`
    SELECT COALESCE(NULLIF(u.display_name, ''), u.uid, sa.name) AS name
    FROM (SELECT 1) AS one
    LEFT JOIN auth.users u ON ${kind} = 'user' AND u.id = ${id}::uuid
    LEFT JOIN auth.service_accounts sa ON ${kind} = 'service_account' AND sa.id = ${id}::uuid
  `;
  await activity.record(
    {
      spaceId: params.spaceId,
      itemId: params.itemId,
      actor: params.actor,
      action: "task.taken_over",
      metadata: { itemTitle: params.itemTitle, from: params.claim.actor, fromName: holder?.name ?? null },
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
    const grant = await createPermissionContext(params.authority, { db: tx }).require(spaceRule, item?.space_id ?? params.spaceId, "write");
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
      ON CONFLICT (item_id) DO UPDATE SET claim = EXCLUDED.claim, progress = EXCLUDED.progress
    `;
    if (params.operation === "claim") {
      if (params.actor.kind === "user") {
        await tx`
          INSERT INTO spaces.item_assignees (item_id, user_id)
          VALUES (${params.itemId}::uuid, ${params.actor.id}::uuid)
          ON CONFLICT DO NOTHING
        `;
      } else {
        await tx`
          INSERT INTO spaces.item_assignees (item_id, service_account_id)
          SELECT ${params.itemId}::uuid, id FROM auth.service_accounts
          WHERE id = ${params.actor.id}::uuid AND kind <> 'user_delegated'
          ON CONFLICT DO NOTHING
        `;
      }
    }
    if (takenOver) {
      await tx`DELETE FROM spaces.item_assignees WHERE item_id = ${params.itemId}::uuid AND (
        (${takenOver.actor.kind} = 'user' AND user_id = ${takenOver.actor.id}::uuid)
        OR (${takenOver.actor.kind} = 'service_account' AND service_account_id = ${takenOver.actor.id}::uuid)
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
