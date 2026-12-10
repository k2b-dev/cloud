import { sql } from "@k2b/cloud";
import { lockAccessMutationAuthority, userFromActor } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import { z } from "zod";
import { app } from "../config";
import { AuditErasureInputSchema, eraseAuditImages } from "../engine/audit-erasure";
import { GridsDbError } from "../engine/store";
import { type BaseCaller, basePermission } from "./access";
import { auditDestructionState } from "./destruction-state";
import { actorIdOf } from "./people";
import { GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";

const DAY_MS = 86_400_000;
class Refused extends Error {
  constructor(readonly error: ServiceError) {
    super(error.message);
  }
}
function refuse(code: string, message: string, status: 409 | 503 = 409): never {
  throw new Refused({ code, message, status });
}

/**
 * Internal job seam, deliberately absent from routes, capabilities and CLI. The caller confirms exact image IDs,
 * incarnation and review head. This slice does not start jobs or claim completion across copies or storage.
 * Invocation requires an exact external intent that was committed and marked started in separate transactions.
 * The in-file receipt cannot replace that ordering or the external restore barrier.
 */
export async function eraseConfirmedAuditImages(
  baseId: string,
  input: z.infer<typeof AuditErasureInputSchema> & { generation: number },
  caller: BaseCaller,
  signal?: AbortSignal,
): Promise<Result<void>> {
  // Parse the additional directory fence independently: the engine input is strict.
  const { generation, ...selection } = input;
  const parsed = AuditErasureInputSchema.safeParse(selection);
  if (!parsed.success || !Number.isSafeInteger(generation) || generation < 0) return fail(err.badInput("Invalid image selection."));
  if (!z.uuid().safeParse(baseId).success) return fail(err.notFound("Base"));
  const deadline = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
  const budget = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const host = new PlatformHost(async () => Number(await app.settings.get("grids.base_bytes")), budget);
  try {
    return await sql.begin(async (tx): Promise<Result<void>> => {
      if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
      const [directory] = await tx<{ generation: number; object: string | null }[]>`
        SELECT generation,object FROM grids.bases WHERE id=${baseId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      const permission = directory ? await basePermission(baseId, caller, tx) : "none";
      if (permission === "none") return fail(err.notFound("Base"));
      if (permission !== "admin") return fail(err.forbidden("Destroying audit images needs Manage."));
      if (directory!.generation !== generation) return fail(err.conflict("The base changed. Review the images again."));
      const state = await auditDestructionState(tx, baseId, { ...parsed.data, generation }, actorIdOf(caller.actor));
      if (state !== "unknown" && state !== "destroyed")
        return fail({
          code: "DESTRUCTION_INTENT_REQUIRED",
          message: "Commit and start the exact destruction confirmation before removing audit images.",
          status: 409,
        });
      const store = await host.open(directory!.object ?? baseId, budget);
      const now = new Date().toISOString();
      await eraseAuditImages(store, parsed.data, {
        actor: actorIdOf(caller.actor),
        now,
        authorize: async (targets) => {
          const ids = [...new Set(targets.map((target) => target.tableId.toLowerCase()))];
          const rows = await tx<{ table_id: string; minimum_days: number | null; held: boolean }[]>`
            SELECT selected.table_id,p.minimum_days, EXISTS (
              SELECT 1 FROM grids.preservation_holds h WHERE h.base_id=${baseId}::uuid AND h.released_at IS NULL
                AND (h.table_id IS NULL OR h.table_id=selected.table_id)) AS held
            FROM unnest(${ids}::uuid[]) AS selected(table_id) LEFT JOIN grids.retention_policies p
              ON p.base_id=${baseId}::uuid AND p.table_id=selected.table_id`;
          const at = Date.parse(now);
          for (const target of targets) {
            const policy = rows.find((row) => row.table_id === target.tableId.toLowerCase());
            if (!policy) refuse("PURGE_GUARD_UNAVAILABLE", "Image retention cannot be checked right now.", 503);
            if (policy.held) refuse("PURGE_HELD", "A preservation hold protects these audit images.");
            if (policy.minimum_days === null) refuse("RETENTION_POLICY_REQUIRED", "Set a retention period before destroying audit images.");
            // Before is superseded by this event; after is superseded by its next event within the confirmed head.
            const stamps = [...(target.before ? [target.event.at] : []), ...(target.after ? [target.event.successor?.at] : [])];
            for (const stamp of stamps) {
              if (!stamp || !Number.isFinite(Date.parse(stamp)))
                refuse("RETENTION_UNRESOLVED", "The image has no confirmed superseding event.");
              if (at < Date.parse(stamp) + policy.minimum_days * DAY_MS)
                refuse("RETENTION_PENDING", "The image retention period has not elapsed.");
            }
          }
          budget.throwIfAborted();
        },
      });
      if (state === "unknown") {
        await tx`UPDATE grids.content_destructions SET state='destroyed',destroyed_at=clock_timestamp(),updated_at=clock_timestamp()
          WHERE base_id=${baseId}::uuid AND job_id=${parsed.data.jobId}::uuid AND state='unknown'`;
        await audit.record(
          {
            action: "grids.content_destruction.images",
            outcome: "allowed",
            actor: { userId: userFromActor(caller.actor)?.id },
            target: { type: "grids_v2_base", id: baseId },
            metadata: { jobId: parsed.data.jobId, actor: actorIdOf(caller.actor), images: parsed.data.items.length },
          },
          tx,
        );
      }
      return ok();
    });
  } catch (error) {
    if (error instanceof Refused) return fail(error.error);
    if (error instanceof GridsDbError) {
      if (["range", "schema_changed", "table_identity", "required"].includes(error.code))
        return fail({
          code: "AUDIT_SELECTION_CHANGED",
          message: "The audit-image selection cannot be applied. Review it again.",
          status: 409,
        });
      return fail(err.unavailable("Audit images could not be destroyed. Retry the same selection."));
    }
    if (budget.aborted) return fail(err.unavailable("Image destruction stopped. Retry the same selection."));
    throw error;
  }
}
