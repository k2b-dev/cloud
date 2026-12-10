import { sql } from "@k2b/cloud";
import { lockAccessMutationAuthority, userFromActor } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { type AuditErasureInput, AuditErasureInputSchema } from "../engine/audit-erasure";
import { type BaseCaller, basePermission } from "./access";
import { actorIdOf } from "./people";

export type AuditDestructionInput = AuditErasureInput & { generation: number };
type State = "pending" | "unknown" | "destroyed" | "cancelled";
const changed = () => fail(err.conflict("The destruction confirmation changed. Review it again."));

/** Escape an aborted PG transaction before mapping an unavailable state read to a service refusal. */
export class DestructionStateUnavailable extends Error {
  constructor(cause: unknown) {
    super("The destruction state cannot be checked right now. Backup restore remains blocked.", { cause });
  }
}

/** State writes use the same authority/base lock order as the eventual destructive step. No stored grant authorizes work. */
async function mutate(
  baseId: string,
  caller: BaseCaller,
  run: (tx: SQL, generation: number) => Promise<Result<void>>,
): Promise<Result<void>> {
  if (!z.uuid().safeParse(baseId).success) return fail(err.notFound("Base"));
  return sql.begin(async (tx): Promise<Result<void>> => {
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
    const [base] = await tx<{ generation: number }[]>`
      SELECT generation FROM grids.bases WHERE id=${baseId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    const permission = base ? await basePermission(baseId, caller, tx) : "none";
    if (permission === "none") return fail(err.notFound("Base"));
    if (permission !== "admin") return fail(err.forbidden("This needs Manage."));
    return run(tx, base!.generation);
  });
}

/**
 * Commit the exact, bounded confirmation and audit before queue submission or external effects. This internal
 * entry grants no ongoing permission: the worker and erasure service must recheck current authority and guards.
 */
export async function prepareAuditDestruction(baseId: string, input: AuditDestructionInput, caller: BaseCaller): Promise<Result<void>> {
  const { generation, ...selection } = input;
  const parsed = AuditErasureInputSchema.safeParse(selection);
  if (!parsed.success || !Number.isSafeInteger(generation) || generation < 0) return fail(err.badInput("Invalid image selection."));
  return mutate(baseId, caller, async (tx, current) => {
    if (current !== generation) return changed();
    const actor = actorIdOf(caller.actor);
    const value = JSON.stringify(parsed.data);
    const [inserted] = await tx`INSERT INTO grids.content_destructions(base_id,job_id,generation,selection,state,created_by)
      VALUES(${baseId}::uuid,${selection.jobId}::uuid,${generation},${value}::text::jsonb,'pending',${actor})
      ON CONFLICT (base_id,job_id) DO NOTHING RETURNING job_id`;
    if (!inserted) {
      const [same] = await tx`SELECT 1 FROM grids.content_destructions WHERE base_id=${baseId}::uuid AND job_id=${selection.jobId}::uuid
        AND generation=${generation} AND selection=${value}::text::jsonb AND created_by=${actor}`;
      return same ? ok() : changed();
    }
    await audit.record(
      {
        action: "grids.content_destruction.confirm",
        outcome: "allowed",
        actor: { userId: userFromActor(caller.actor)?.id },
        target: { type: "grids_v2_base", id: baseId },
        metadata: { jobId: selection.jobId, generation, actor, images: selection.items.length },
      },
      tx,
    );
    return ok();
  });
}

/** Commit unknown before invoking a destructive step: a lost answer can never reopen restore. */
export function beginAuditDestruction(baseId: string, jobId: string, caller: BaseCaller): Promise<Result<void>> {
  if (!z.uuid().safeParse(jobId).success) return Promise.resolve(fail(err.badInput("Invalid destruction job.")));
  return mutate(baseId, caller, async (tx, generation) => {
    const [row] = await tx`UPDATE grids.content_destructions SET
      updated_at=CASE WHEN state='pending' THEN clock_timestamp() ELSE updated_at END,
      state=CASE WHEN state='pending' THEN 'unknown' ELSE state END
      WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid AND generation=${generation}
        AND created_by=${actorIdOf(caller.actor)} AND state IN ('pending','unknown','destroyed') RETURNING job_id`;
    return row ? ok() : changed();
  });
}

/** Only a never-started confirmation can be cancelled without retaining the restore barrier. */
export function cancelPendingAuditDestruction(baseId: string, jobId: string, caller: BaseCaller): Promise<Result<void>> {
  if (!z.uuid().safeParse(jobId).success) return Promise.resolve(fail(err.badInput("Invalid destruction job.")));
  return mutate(baseId, caller, async (tx) => {
    const [row] = await tx`UPDATE grids.content_destructions SET
      updated_at=clock_timestamp(), state='cancelled'
      WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid
        AND state='pending' RETURNING job_id`;
    if (!row) {
      const [cancelled] = await tx`SELECT 1 FROM grids.content_destructions
        WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid AND state='cancelled'`;
      return cancelled ? ok() : changed();
    }
    await audit.record(
      {
        action: "grids.content_destruction.cancel",
        outcome: "allowed",
        actor: { userId: userFromActor(caller.actor)?.id },
        target: { type: "grids_v2_base", id: baseId },
        metadata: { jobId, actor: actorIdOf(caller.actor) },
      },
      tx,
    );
    return ok();
  });
}

/** Read under the restore's base lock, before touching any SQLite object. One indexed statement for all history. */
export async function checkDestructionRestore(baseId: string, tx: SQL): Promise<Result<void>> {
  try {
    const [state] = await tx<{ pending: boolean; unknown: boolean; destroyed: boolean }[]>`SELECT
      EXISTS (SELECT 1 FROM grids.content_destructions WHERE base_id=${baseId}::uuid AND state='pending') AS pending,
      EXISTS (SELECT 1 FROM grids.content_destructions WHERE base_id=${baseId}::uuid AND state='unknown') AS unknown,
      EXISTS (SELECT 1 FROM grids.content_destructions WHERE base_id=${baseId}::uuid AND state='destroyed') AS destroyed`;
    if (!state) throw new Error("missing destruction state");
    if (state.unknown)
      return fail({
        code: "RESTORE_DESTRUCTION_UNKNOWN",
        message: "A destruction step has an unknown result. Resolve it before restoring a backup.",
        status: 409,
      });
    if (state.pending)
      return fail({
        code: "RESTORE_DESTRUCTION_PENDING",
        message: "A confirmed destruction is pending. Finish or cancel it before restoring a backup.",
        status: 409,
      });
    if (state.destroyed)
      return fail({
        code: "RESTORE_CONTENT_DESTROYED",
        message: "Content of this base was destroyed. Restoring a backup could bring it back and is blocked.",
        status: 409,
      });
    return ok();
  } catch (cause) {
    throw new DestructionStateUnavailable(cause);
  }
}

/** Exact confirmation check only; permission, generation, Holds and expiry remain the erasure service's responsibility. */
export async function auditDestructionState(tx: SQL, baseId: string, input: AuditDestructionInput, actor: string): Promise<State | null> {
  const { generation, ...selection } = input;
  const [row] = await tx<{ state: State }[]>`SELECT state FROM grids.content_destructions
    WHERE base_id=${baseId}::uuid AND job_id=${selection.jobId}::uuid AND generation=${generation}
      AND selection=${JSON.stringify(selection)}::text::jsonb AND created_by=${actor}`;
  return row?.state ?? null;
}
