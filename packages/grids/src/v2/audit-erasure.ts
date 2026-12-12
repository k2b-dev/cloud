import { sql } from "@k2b/cloud";
import { lockAccessMutationAuthority, userFromActor } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import { z } from "zod";
import { app } from "../config";
import { AuditErasureInputSchema, eraseAuditImages } from "../engine/audit-erasure";
import { advanceDestructionFence } from "../engine/destruction-fence";
import { GridsDbError } from "../engine/store";
import { type BaseCaller, requireBase } from "./access";
import { checkAuditImageRetention } from "./audit-retention";
import { checkDestructionClaim, type DestructionClaim } from "./destruction-contracts";
import { auditDestructionState, resetUnstartedContent } from "./destruction-state";
import { actorIdOf } from "./people";
import { GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";

class Refused extends Error {
  constructor(readonly error: ServiceError) {
    super(error.message);
  }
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
  claim?: DestructionClaim,
  freshStart = false,
): Promise<Result<void>> {
  // Parse the additional directory fence independently: the engine input is strict.
  const { generation, ...selection } = input;
  const parsed = AuditErasureInputSchema.safeParse(selection);
  if (!z.uuid().safeParse(baseId).success) return fail(err.notFound("Base"));
  const deadline = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
  const budget = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const host = new PlatformHost(async () => Number(await app.settings.get("grids.base_bytes")), budget);
  let effectAttempted = false;
  try {
    return await sql.begin(async (tx): Promise<Result<void>> => {
      if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
      const [directory] = await tx<{ generation: number; object: string | null }[]>`
        SELECT generation,object FROM grids.bases WHERE id=${baseId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      const admitted = directory ? await requireBase(baseId, caller, "admin", tx) : null;
      if (!directory || !admitted) return fail(err.notFound("Base"));
      if (!admitted.id) return fail(err.forbidden("Destroying audit images needs Manage."));
      baseId = admitted.id;
      if (!parsed.success || !Number.isSafeInteger(generation) || generation < 0) return fail(err.badInput("Invalid image selection."));
      if (directory.generation !== generation) return fail(err.conflict("The base changed. Review the images again."));
      if (claim) {
        const allowed = await checkDestructionClaim(tx, baseId, claim);
        if (!allowed.ok) return allowed;
      }
      const state = await auditDestructionState(tx, baseId, { ...parsed.data, generation }, actorIdOf(caller.actor));
      if (state !== "unknown" && state !== "destroyed")
        return fail({
          code: "DESTRUCTION_INTENT_REQUIRED",
          message: "Commit and start the exact destruction confirmation before removing audit images.",
          status: 409,
        });
      const store = await host.open(directory.object ?? baseId, budget);
      if (claim) await advanceDestructionFence(store, claim);
      const now = new Date().toISOString();
      await eraseAuditImages(store, parsed.data, {
        actor: actorIdOf(caller.actor),
        now,
        claim,
        beforeWrite: () => {
          effectAttempted = true;
        },
        authorize: async (targets) => {
          const allowed = await checkAuditImageRetention(tx, baseId, targets, now, budget);
          if (!allowed.ok) throw new Refused(allowed.error);
        },
      });
      // Receipt creation proves logical erasure; storage completion is a separate required effect.
      await host.finishErasure(directory.object ?? baseId, budget);
      if (state === "unknown") {
        await tx`UPDATE grids.content_destructions SET state='destroyed',destroyed_at=clock_timestamp(),updated_at=clock_timestamp(),resolved_by=${actorIdOf(caller.actor)}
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
  } finally {
    if (freshStart && claim && !effectAttempted && parsed.success)
      await resetUnstartedContent(baseId, parsed.data.jobId, generation, claim);
  }
}
