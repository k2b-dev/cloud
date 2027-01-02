import { sql } from "@k2b/cloud";
import { lockAccessMutationAuthority } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { app } from "../config";
import { type AuditErasureInput, AuditErasureInputSchema, AuditErasureReceiptSchema } from "../engine/audit-erasure";
import { auditImageInventory } from "../engine/audit-images";
import { schemaGuard } from "../engine/ddl";
import { GridsDbError } from "../engine/store";
import { type BaseCaller, baseTransaction, confirmedByOf, requireBase } from "./access";
import { checkAuditImageRetention } from "./audit-retention";
import { checkDestructionClaim, type DestructionClaim } from "./destruction-contracts";
import { actorIdOf, personIdOf } from "./people";
import { GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";

export type AuditDestructionInput = AuditErasureInput & { generation: number };
type State = "pending" | "unknown" | "destroyed" | "cancelled" | "superseded";
const changed = () => fail(err.conflict("The destruction confirmation changed. Review it again."));

/** Escape an aborted PG transaction before mapping an unavailable state read to a service refusal. */
export class DestructionStateUnavailable extends Error {
  constructor(cause: unknown) {
    super("The destruction state cannot be checked right now. Backup restore remains blocked.", { cause });
  }
}

/** State writes use the same authority/base lock order as the eventual destructive step. No stored grant authorizes work. */
async function mutate<T>(
  baseId: string,
  caller: BaseCaller,
  run: (tx: SQL, baseId: string, generation: number, object: string) => Promise<Result<T>>,
  claim?: DestructionClaim,
): Promise<Result<T>> {
  if (!z.uuid().safeParse(baseId).success) return fail(err.notFound("Base"));
  return baseTransaction(async (tx): Promise<Result<T>> => {
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
    const [base] = await tx<{ generation: number; object: string | null; purge_started_at: Date | null }[]>`
      SELECT generation,object,purge_started_at FROM grids.bases WHERE id=${baseId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    const admitted = base ? await requireBase(baseId, caller, "admin", tx) : null;
    if (!base || !admitted) return fail(err.notFound("Base"));
    if (!admitted.id) return fail(err.forbidden("This needs Manage."));
    baseId = admitted.id;
    if (base.purge_started_at) return fail(err.conflict("The base is being removed."));
    if (claim) {
      const allowed = await checkDestructionClaim(tx, baseId, claim);
      if (!allowed.ok) return allowed;
    }
    return run(tx, baseId, base.generation, base.object ?? baseId);
  });
}

/**
 * Commit the exact, bounded confirmation and audit before queue submission or external effects. This internal
 * entry grants no ongoing permission: the worker and erasure service must recheck current authority and guards.
 */
export async function prepareAuditDestruction(
  baseId: string,
  input: AuditDestructionInput,
  caller: BaseCaller,
  claim?: DestructionClaim,
): Promise<Result<void>> {
  const { generation, ...selection } = input;
  const parsed = AuditErasureInputSchema.safeParse(selection);
  return mutate(
    baseId,
    caller,
    async (tx, baseId, current) => {
      if (!parsed.success || !Number.isSafeInteger(generation) || generation < 0) return fail(err.badInput("Invalid image selection."));
      if (current !== generation) return changed();
      const confirmedBy = confirmedByOf(caller);
      const value = JSON.stringify(parsed.data);
      const [inserted] = await tx`INSERT INTO grids.content_destructions(base_id,job_id,generation,selection,state,created_by)
      VALUES(${baseId}::uuid,${selection.jobId}::uuid,${generation},${value}::text::jsonb,'pending',${confirmedBy})
      ON CONFLICT (base_id,job_id) DO NOTHING RETURNING job_id`;
      if (!inserted) {
        const [same] = await tx`SELECT 1 FROM grids.content_destructions WHERE base_id=${baseId}::uuid AND job_id=${selection.jobId}::uuid
        AND generation=${generation} AND selection=${value}::text::jsonb AND created_by=${confirmedBy}`;
        if (same && claim)
          await tx`UPDATE grids.content_destructions SET state='pending',resolved_by=NULL,updated_at=clock_timestamp()
        WHERE base_id=${baseId}::uuid AND job_id=${selection.jobId}::uuid AND state='cancelled'`;
        return same ? ok() : changed();
      }
      await audit.record(
        {
          action: "grids.content_destruction.confirm",
          outcome: "allowed",
          actor: { userId: personIdOf(caller) },
          target: { type: "grids_v2_base", id: baseId },
          metadata: { jobId: selection.jobId, generation, actor: actorIdOf(caller.actor), images: selection.items.length },
        },
        tx,
      );
      return ok();
    },
    claim,
  );
}

/** Commit unknown before invoking a destructive step: a lost answer can never reopen restore. */
export async function beginAuditDestruction(
  baseId: string,
  jobId: string,
  caller: BaseCaller,
  claim?: DestructionClaim,
): Promise<Result<boolean>> {
  if (!z.uuid().safeParse(jobId).success) return fail(err.badInput("Invalid destruction job."));
  const budget = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
  const host = new PlatformHost(async () => Number(await app.settings.get("grids.base_bytes")), budget);
  try {
    return await mutate(
      baseId,
      caller,
      async (tx, baseId, generation, object) => {
        const [confirmation] = await tx<{ state: State; selection: unknown }[]>`SELECT state,selection
        FROM grids.content_destructions WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid
          AND generation=${generation} AND created_by=${confirmedByOf(caller)} AND state IN ('pending','unknown','destroyed')`;
        if (!confirmation) return changed();
        if (confirmation.state !== "pending") {
          if (confirmation.state === "unknown")
            await tx`UPDATE grids.content_destructions SET started_by_claim=${claim ? JSON.stringify(claim) : null}::text::jsonb
              WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid`;
          return ok(false);
        }
        const parsed = AuditErasureInputSchema.safeParse(confirmation.selection);
        if (!parsed.success) return changed();
        const selection = parsed.data;
        const store = await host.open(object, budget);
        const [schema] = await store.query("SELECT json_extract(value,'$.version') AS version FROM grids_meta WHERE key='schema'");
        if (schema?.version !== selection.schemaVersion) return changed();
        const inventory = await auditImageInventory(store, {
          binding: selection.binding,
          throughAuditId: selection.throughAuditId,
          auditIds: selection.items.map((item) => item.auditId),
          limit: selection.items.length,
        });
        if (
          !inventory.complete ||
          inventory.entries.length !== selection.items.length ||
          selection.items.some((item) => {
            const event = inventory.entries.find((entry) => entry.auditId === item.auditId);
            return (
              event?.tableId !== item.tableId.toLowerCase() || (item.before && !event.images.before) || (item.after && !event.images.after)
            );
          })
        )
          return changed();
        const targets = selection.items.map((item) => ({
          ...item,
          event: inventory.entries.find((entry) => entry.auditId === item.auditId)!,
        }));
        const allowed = await checkAuditImageRetention(tx, baseId, targets, new Date().toISOString(), budget);
        if (!allowed.ok) return allowed;
        const [row] = await tx`UPDATE grids.content_destructions SET
      updated_at=CASE WHEN state='pending' THEN clock_timestamp() ELSE updated_at END,
      state=CASE WHEN state='pending' THEN 'unknown' ELSE state END,
      started_by_claim=${claim ? JSON.stringify(claim) : null}::text::jsonb
      WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid AND generation=${generation}
        AND created_by=${confirmedByOf(caller)} AND state IN ('pending','unknown','destroyed') RETURNING job_id`;
        return row ? ok(true) : changed();
      },
      claim,
    );
  } catch (error) {
    if (error instanceof GridsDbError) {
      if (["range", "schema_changed", "table_identity"].includes(error.code)) return changed();
      return fail(err.unavailable("The confirmed images could not be checked. The destruction has not started."));
    }
    if (budget.aborted) return fail(err.unavailable("The confirmed images could not be checked. The destruction has not started."));
    throw error;
  }
}

/** This delivery sent no effect. Its committed start marker prevents clearing a newer attempt or parent job. */
export async function resetUnstartedContent(baseId: string, jobId: string, generation: number, claim: DestructionClaim) {
  await sql.begin(async (tx) => {
    await tx`SELECT id FROM grids.bases WHERE id=${baseId}::uuid FOR UPDATE`;
    const [parent] = await tx<{ status: string }[]>`SELECT status FROM grids.destruction_jobs
      WHERE id=${claim.id}::uuid AND base_id=${baseId}::uuid AND generation=${generation} AND attempt=${claim.attempt}
        AND ((fence=${claim.fence} AND status IN ('running','failed'))
          OR (fence=${claim.fence + 1} AND status IN ('cancelling','cancelled')))`;
    if (!parent) return;
    const cancelled = parent.status === "cancelling" || parent.status === "cancelled";
    const rows = await tx`UPDATE grids.content_destructions SET state=${cancelled ? "cancelled" : "pending"},
      resolved_by=${cancelled ? `job:${claim.id}` : null},started_by_claim=NULL,updated_at=clock_timestamp()
      WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid AND generation=${generation} AND state='unknown'
        AND started_by_claim=${JSON.stringify(claim)}::text::jsonb RETURNING job_id`;
    if (cancelled && rows.length)
      await tx`UPDATE grids.destruction_jobs SET results=jsonb_set(results,ARRAY[${String(claim.item)}],
        (results->(${claim.item}::int)) || '{"state":"pending","error":null}'::jsonb),updated_at=clock_timestamp()
        WHERE id=${claim.id}::uuid AND attempt=${claim.attempt} AND fence=${claim.fence + 1}
          AND status IN ('cancelling','cancelled')`;
  });
}

/** Only a never-started confirmation can be cancelled without retaining the restore barrier. */
export function cancelPendingAuditDestruction(baseId: string, jobId: string, caller: BaseCaller): Promise<Result<void>> {
  if (!z.uuid().safeParse(jobId).success) return Promise.resolve(fail(err.badInput("Invalid destruction job.")));
  return mutate(baseId, caller, async (tx, baseId) => {
    const [row] = await tx`UPDATE grids.content_destructions SET
      updated_at=clock_timestamp(), state='cancelled',resolved_by=${actorIdOf(caller.actor)}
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
        actor: { userId: personIdOf(caller) },
        target: { type: "grids_v2_base", id: baseId },
        metadata: { jobId, actor: actorIdOf(caller.actor) },
      },
      tx,
    );
    return ok();
  });
}

/**
 * Read evidence, never repeat logical destruction. A current manager can record a completed step even after
 * the confirming actor loses access or a later schema version makes destructive replay impossible.
 * Job completion additionally binds the exact confirmation and finishes storage before resolving unknown.
 */
export async function reconcileAuditDestruction(
  baseId: string,
  jobId: string,
  caller: BaseCaller,
  completion?: { generation: number; selection: AuditErasureInput; confirmedBy: string; claim?: DestructionClaim },
): Promise<Result<void>> {
  if (!z.uuid().safeParse(jobId).success) return fail(err.badInput("Invalid destruction job."));
  const budget = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
  const host = new PlatformHost(async () => Number(await app.settings.get("grids.base_bytes")), budget);
  try {
    return await mutate(
      baseId,
      caller,
      async (tx, baseId, generation, object) => {
        const [row] = await tx<{ state: State; generation: number; selection: unknown; created_by: string }[]>`
        SELECT state,generation,selection,created_by FROM grids.content_destructions
        WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid
          AND (${completion === undefined} OR generation=${completion?.generation ?? 0}
            AND created_by=${completion?.confirmedBy ?? ""} AND selection=${JSON.stringify(completion?.selection ?? null)}::text::jsonb)`;
        if (!row || row.state === "pending" || row.generation !== generation) return changed();
        if (row.state !== "unknown") {
          if (completion && row.state === "destroyed") await host.finishErasure(object, budget);
          return ok();
        }
        const input = AuditErasureInputSchema.safeParse(row.selection);
        if (!input.success || input.data.jobId.toLowerCase() !== jobId.toLowerCase()) return changed();
        const selection = input.data;
        const store = await host.open(object, budget);
        const [head] = await store.query(`SELECT json_extract(value,'$.version') AS version,
        (SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='grids_context_schema') AS version_guard,
        EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='grids_audit_erasures') AS receipts
        FROM grids_meta WHERE key='schema'`);
        const receipts =
          head?.receipts === 1
            ? await store.query(
                `SELECT e.*,CASE WHEN a.id IS NOT NULL AND (NOT e.erase_before OR a.before IS NULL)
            AND (NOT e.erase_after OR a.after IS NULL) THEN 1 ELSE 0 END AS cleared
          FROM grids_audit_erasures e LEFT JOIN grids_audit a ON a.id=e.audit_id WHERE e.job_id=? LIMIT ?`,
                [selection.jobId, selection.items.length + 1],
              )
            : [];
        const evidence = z.array(AuditErasureReceiptSchema.extend({ cleared: z.literal(1) })).safeParse(receipts);
        const complete =
          evidence.success &&
          evidence.data.length === selection.items.length &&
          selection.items.every((item) =>
            evidence.data.some(
              (receipt) =>
                receipt.job_id.toLowerCase() === selection.jobId.toLowerCase() &&
                receipt.audit_id === item.auditId &&
                receipt.table_id.toLowerCase() === item.tableId.toLowerCase() &&
                receipt.actor === row.created_by &&
                receipt.erase_before === Number(item.before) &&
                receipt.erase_after === Number(item.after),
            ),
          );
        // Schema versions only increase, including backup restore. The same SQLite write envelope checks the
        // expected version atomically, so a newer schema plus no receipts proves the old step cannot have
        // committed or commit later. An unsupported guard, binding mismatch, absent object or partial evidence
        // proves nothing. Exact guard text deliberately fails closed; keep older-file compatibility tested.
        const superseded =
          receipts.length === 0 &&
          head?.version_guard === schemaGuard() &&
          Number.isSafeInteger(head.version) &&
          Number(head.version) > selection.schemaVersion;
        if (!complete && !superseded)
          return fail({
            code: "DESTRUCTION_UNRESOLVED",
            message: "The destruction result cannot be established from its receipts. Backup restore remains blocked.",
            status: 409,
          });
        const actor = actorIdOf(caller.actor);
        if (complete && evidence.success) {
          // Job recovery requires physical completion before resolving unknown. A failed storage step
          // leaves both the durable uncertainty and its Hold/restore barriers in place.
          if (completion) await host.finishErasure(object, budget);
          const at = evidence.data
            .map((receipt) => receipt.at)
            .sort()
            .at(-1)!;
          await tx`UPDATE grids.content_destructions SET state='destroyed',destroyed_at=${at}::timestamptz,
          resolved_by=${actor},updated_at=clock_timestamp() WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid AND state='unknown'`;
        } else {
          await tx`UPDATE grids.content_destructions SET state='superseded',superseded_version=${Number(head!.version)},
          resolved_by=${actor},updated_at=clock_timestamp() WHERE base_id=${baseId}::uuid AND job_id=${jobId}::uuid AND state='unknown'`;
        }
        await audit.record(
          {
            action: complete ? "grids.content_destruction.images" : "grids.content_destruction.supersede",
            outcome: "allowed",
            actor: { userId: personIdOf(caller) },
            target: { type: "grids_v2_base", id: baseId },
            metadata: {
              jobId,
              actor,
              confirmedBy: row.created_by,
              images: selection.items.length,
              reconciled: true,
              ...(superseded && !complete ? { schemaVersion: Number(head!.version) } : {}),
            },
          },
          tx,
        );
        return ok();
      },
      completion?.claim,
    );
  } catch (error) {
    if (error instanceof GridsDbError || budget.aborted)
      return fail(err.unavailable("The destruction evidence could not be checked. Backup restore remains blocked."));
    throw error;
  }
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
