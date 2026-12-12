import { sql } from "@k2b/cloud";
import { lockAccessMutationAuthority, userFromActor } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { app } from "../config";
import { AUDIT_EVENT_METADATA_SQL, AuditEventMetadataSchema } from "../engine/audit-event";
import { auditImageInventory } from "../engine/audit-images";
import { GRIDS_QUERY_BYTES, GridsDbError } from "../engine/store";
import { type BaseCaller, requireBase } from "./access";
import { eraseConfirmedAuditImages } from "./audit-erasure";
import { checkDestructionClaim, type DestructionClaim, type DestructionTarget } from "./destruction-contracts";
import {
  auditDestructionState,
  beginAuditDestruction,
  prepareAuditDestruction,
  reconcileAuditDestruction,
  resetUnstartedContent,
} from "./destruction-state";
import { actorIdOf } from "./people";
import { GRIDS_RSQL_BUDGETS, generationIn, PlatformHost } from "./platform-store";
import type { ContentObject } from "./trash-contracts";

type Directory = { generation: number; object: string; created_at: Date; purge_started_at: Date | null };
type CopyTarget = Extract<DestructionTarget, { kind: "copy" }>;
const changed = () => fail(err.conflict("The retained copy changed or is still needed. Review it again."));
const host = (signal: AbortSignal) => new PlatformHost(async () => Number(await app.settings.get("grids.base_bytes")), signal);

async function locked<T>(
  baseId: string,
  caller: BaseCaller,
  use: (tx: SQL, baseId: string, base: Directory) => Promise<Result<T>>,
): Promise<Result<T>> {
  if (!z.uuid().safeParse(baseId).success) return fail(err.notFound("Base"));
  return sql.begin(async (tx): Promise<Result<T>> => {
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
    const [base] = await tx<Directory[]>`SELECT generation,coalesce(object,id::text) AS object,created_at,purge_started_at
      FROM grids.bases WHERE id=${baseId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    const admitted = base ? await requireBase(baseId, caller, "admin", tx) : null;
    if (!base || !admitted) return fail(err.notFound("Base"));
    if (!admitted.id) return fail(err.forbidden("This needs Manage."));
    baseId = admitted.id;
    if (base.purge_started_at) return fail(err.conflict("The base is being removed."));
    return use(tx, baseId, base);
  });
}

/** Review metadata only. Every write repeats permission and storage evidence under the base lock. */
export async function reviewAuditImages(
  baseId: string,
  caller: BaseCaller,
  input: { after?: number; throughAuditId?: number; binding?: string } = {},
) {
  const signal = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
  return review(baseId, caller, async (baseId, base) => {
    const store = await host(signal).open(base.object);
    const [schema] = await store.query("SELECT json_extract(value,'$.version') AS version FROM grids_meta WHERE key='schema'");
    return ok({
      generation: base.generation,
      schemaVersion: Number(schema!.version),
      ...(await auditImageInventory(store, { ...input, limit: 20 })),
    });
  });
}

export async function reviewRetainedCopies(baseId: string, caller: BaseCaller, after?: string) {
  const signal = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
  return review(baseId, caller, async (baseId, base) => {
    const storage = host(signal);
    const page = await storage.contents(baseId, base.created_at.toISOString(), { after, limit: 20 }, signal);
    const removable = await storage.removable(baseId, base, signal);
    const entries = [];
    for (const copy of page.entries)
      entries.push({
        object: copy.object,
        createdAt: copy.createdAt,
        complete: copy.complete,
        selectable:
          copy.object !== base.object &&
          !(await storage.reusableBackup(base.object, copy.object, signal)) &&
          (await removable(copy.object)),
      });
    return ok({ generation: base.generation, entries, next: page.next });
  });
}

/** Review is an optimistic snapshot, never admission. Do not retain write locks during storage inspection. */
async function review<T>(
  baseId: string,
  caller: BaseCaller,
  use: (baseId: string, base: Directory) => Promise<Result<T>>,
): Promise<Result<T>> {
  if (!z.uuid().safeParse(baseId).success) return fail(err.notFound("Base"));
  try {
    const [base] = await sql<Directory[]>`SELECT generation,coalesce(object,id::text) AS object,created_at,purge_started_at
      FROM grids.bases WHERE id=${baseId}::uuid AND deleted_at IS NULL`;
    if (!base) return fail(err.notFound("Base"));
    const admitted = await requireBase(baseId, caller, "admin");
    if (!admitted) return fail(err.notFound("Base"));
    if (!admitted.id) return fail(err.forbidden("This needs Manage."));
    baseId = admitted.id;
    if (base.purge_started_at) return fail(err.conflict("The base is being removed."));
    return await use(baseId, base);
  } catch (error) {
    if (error instanceof GridsDbError && ["range", "table_identity"].includes(error.code))
      return fail(err.badInput("Invalid content review cursor. Review the current selection again."));
    if (error instanceof GridsDbError || (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)))
      return fail(err.unavailable("The retained content cannot be reviewed right now. Try again."));
    throw error;
  }
}

/** Every known incarnation needs a period; unknown attribution or a missing stamp never authorizes removal. */
async function copyRetention(tx: SQL, baseId: string, copy: ContentObject, signal: AbortSignal): Promise<Result<void>> {
  if (!copy.complete || !copy.createdAt || !z.iso.datetime().safeParse(copy.createdAt).success)
    return fail(err.conflict("This copy has no complete content attribution or creation time. It must be kept."));
  const [base] = await tx<{ held: boolean }[]>`SELECT EXISTS (SELECT 1 FROM grids.preservation_holds
    WHERE base_id=${baseId}::uuid AND released_at IS NULL AND table_id IS NULL) AS held`;
  if (base?.held) return fail({ code: "PURGE_HELD", message: "A preservation hold keeps this copy.", status: 409 });
  let after: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await copy.tables({ after, limit: 1000 });
    if (!page.complete) return fail(err.conflict("This copy has unresolved table identities and must be kept."));
    const ids = page.entries.map((table) => table.id);
    const [state] = await tx<{ held: boolean; missing: boolean; days: number | null }[]>`SELECT
      EXISTS (SELECT 1 FROM grids.preservation_holds WHERE base_id=${baseId}::uuid AND released_at IS NULL
        AND table_id=ANY(${ids}::uuid[])) AS held,
      EXISTS (SELECT 1 FROM unnest(${ids}::uuid[]) AS t(id) LEFT JOIN grids.retention_policies p
        ON p.base_id=${baseId}::uuid AND p.table_id=t.id WHERE p.minimum_days IS NULL) AS missing,
      (SELECT max(minimum_days) FROM grids.retention_policies WHERE base_id=${baseId}::uuid AND table_id=ANY(${ids}::uuid[])) AS days`;
    if (!state) return fail(err.unavailable("The copy retention could not be checked."));
    if (state.held) return fail({ code: "PURGE_HELD", message: "A preservation hold keeps this copy.", status: 409 });
    if (state.missing)
      return fail({ code: "RETENTION_POLICY_REQUIRED", message: "Every table in the copy needs a retention period.", status: 409 });
    if (Date.now() < Date.parse(copy.createdAt) + (state.days ?? 0) * 86_400_000)
      return fail({ code: "RETENTION_PENDING", message: "A retention period of this copy has not elapsed.", status: 409 });
    after = page.next ?? undefined;
  } while (after);
  return ok();
}

const Metadata = z.object({
  audit_id: z.number().int().positive(),
  table_id: z.uuid(),
  table_name: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
  row_id: z.number().int().positive(),
  at: z.iso.datetime(),
  actor: z.string().min(1).max(52),
  operation: z.enum(["insert", "update", "delete"]),
  event: AuditEventMetadataSchema,
});

/** One archive page per delivery, then a separate committed unknown state before the irreversible effect. */
async function destroyCopy(
  baseId: string,
  generation: number,
  target: CopyTarget,
  caller: BaseCaller,
  claim: DestructionClaim,
  signal: AbortSignal,
): Promise<Result<boolean>> {
  const storage = host(signal);
  let ready = false,
    newlyStarted = false,
    effectAttempted = false;
  const prepared = await locked(baseId, caller, async (tx, baseId, base) => {
    if (base.generation !== generation) return changed();
    const allowed = await checkDestructionClaim(tx, baseId, claim);
    if (!allowed.ok) return allowed;
    // Namespace names are internal coordinates. Never let a confirmation escape its exact base family.
    if (target.object !== baseId && !target.object.startsWith(`${baseId}:`)) return changed();
    if (
      target.object === base.object ||
      generationIn(baseId, target.object) > generation ||
      (await storage.reusableBackup(base.object, target.object, signal))
    )
      return changed();
    const value = JSON.stringify(target);
    const [intent] = await tx<
      { state: string; archived_through: number; archive_complete: boolean }[]
    >`SELECT state,archived_through,archive_complete
      FROM grids.content_destructions WHERE base_id=${baseId}::uuid AND job_id=${target.jobId}::uuid
        AND generation=${generation} AND selection=${value}::text::jsonb AND created_by=${actorIdOf(caller.actor)}`;
    if (intent?.state === "destroyed") return ok(true);
    if (intent?.state === "cancelled") {
      await tx`UPDATE grids.content_destructions SET state='pending',resolved_by=NULL,updated_at=clock_timestamp()
        WHERE base_id=${baseId}::uuid AND job_id=${target.jobId}::uuid AND state='cancelled'`;
      return ok(false);
    }
    if (intent && !["pending", "unknown"].includes(intent.state)) return changed();
    // A previous removal answer may have cleared placement while the namespace still exists.
    // Only storage evidence decides recovery of an exact, fully archived unknown confirmation.
    const recovering = intent?.state === "unknown" && intent.archive_complete;
    const present = recovering ? !(await storage.absent(target.object, signal)) : await storage.exists(target.object, signal);
    if (recovering && !present) {
      await storage.remove(target.object, { backup: false, signal });
      await completeCopy(tx, baseId, target, caller);
      return ok(true);
    }
    if (!present || !(await (await storage.removable(baseId, base, signal))(target.object))) return changed();
    const copy = await storage.content(target.object, target.object === baseId ? base.created_at.toISOString() : null, signal);
    if (copy.createdAt !== target.createdAt) return changed();
    const retained = await copyRetention(tx, baseId, copy, signal);
    if (!retained.ok) return retained;
    if (!intent) {
      const inserted = await tx`INSERT INTO grids.content_destructions(base_id,job_id,generation,selection,state,created_by)
        VALUES(${baseId}::uuid,${target.jobId}::uuid,${generation},${value}::text::jsonb,'pending',${actorIdOf(caller.actor)})
        ON CONFLICT DO NOTHING RETURNING job_id`;
      if (!inserted.length) return changed();
      await audit.record(
        {
          action: "grids.content_destruction.confirm",
          outcome: "allowed",
          actor: { userId: userFromActor(caller.actor)?.id },
          target: { type: "grids_v2_base", id: baseId },
          metadata: { jobId: target.jobId, kind: "copy", actor: actorIdOf(caller.actor) },
        },
        tx,
      );
      return ok(false);
    }
    if (!intent.archive_complete) {
      const store = await storage.open(target.object);
      const rows = await store.query(
        `WITH page AS (SELECT a.id AS audit_id,a.table_name,a.row_id,a.at,a.actor,a.op AS operation,
        coalesce((SELECT value FROM grids_meta WHERE key='audit_event:'||a.id),${AUDIT_EVENT_METADATA_SQL}) AS event,
        (SELECT id FROM grids_table_lifetimes WHERE name=a.table_name AND first_audit_id<=a.id
          AND (last_audit_id IS NULL OR last_audit_id>=a.id) ORDER BY first_audit_id DESC LIMIT 1) AS table_id
        FROM grids_audit a WHERE a.id>? ORDER BY a.id LIMIT 1000), sized AS (
          SELECT *,sum(length(CAST(event AS BLOB))+512) OVER (ORDER BY audit_id) AS bytes FROM page)
        SELECT audit_id,table_name,row_id,at,actor,operation,event,table_id FROM sized WHERE bytes<=? ORDER BY audit_id`,
        [Number(intent.archived_through), (GRIDS_QUERY_BYTES * 3) / 4],
      );
      if (!rows.length && (await store.query("SELECT id FROM grids_audit WHERE id>? LIMIT 1", [Number(intent.archived_through)])).length)
        return fail(err.conflict("This copy has audit metadata that cannot be archived within the storage budget. It must be kept."));
      const parsed = z
        .array(
          Metadata.extend({
            event: z
              .string()
              .transform((value, ctx) => {
                try {
                  return JSON.parse(value) as unknown;
                } catch {
                  ctx.addIssue({ code: "custom", message: "Invalid event metadata" });
                  return z.NEVER;
                }
              })
              .pipe(AuditEventMetadataSchema),
          }),
        )
        .safeParse(rows);
      if (!parsed.success) return fail(err.conflict("This copy has unresolved audit metadata and must be kept."));
      const page = parsed.data;
      if (page.length)
        await tx`INSERT INTO grids.copy_audit_metadata(base_id,object,audit_id,table_id,table_name,row_id,at,actor,operation,event)
        SELECT ${baseId}::uuid,${target.object},m.* FROM jsonb_to_recordset(${JSON.stringify(page)}::text::jsonb)
          AS m(audit_id bigint,table_id uuid,table_name text,row_id bigint,at timestamptz,actor text,operation text,event jsonb)
        ON CONFLICT DO NOTHING`;
      await tx`UPDATE grids.content_destructions SET archived_through=${page.at(-1)?.audit_id ?? Number(intent.archived_through)},
        archive_complete=${page.length === 0},updated_at=clock_timestamp() WHERE base_id=${baseId}::uuid AND job_id=${target.jobId}::uuid`;
      return ok(false);
    }
    newlyStarted = intent.state === "pending";
    // Commit ownership even for an unknown replay before a later transaction can send its effect.
    await tx`UPDATE grids.content_destructions SET state='unknown',started_by_claim=${JSON.stringify(claim)}::text::jsonb,
      updated_at=clock_timestamp() WHERE base_id=${baseId}::uuid AND job_id=${target.jobId}::uuid`;
    ready = true;
    return ok(false);
  });
  if (!prepared.ok || !ready) return prepared;
  try {
    return await locked(baseId, caller, async (tx, baseId, base) => {
      if (base.generation !== generation) return changed();
      const allowed = await checkDestructionClaim(tx, baseId, claim);
      if (!allowed.ok) return allowed;
      const state = await copyDestructionState(tx, baseId, target, generation, actorIdOf(caller.actor));
      if (state !== "unknown") return changed();
      if (await storage.absent(target.object, signal)) {
        await storage.remove(target.object, { backup: false, signal });
        await completeCopy(tx, baseId, target, caller);
        return ok(true);
      }
      if (
        target.object === base.object ||
        (await storage.reusableBackup(base.object, target.object, signal)) ||
        !(await (
          await storage.removable(baseId, base, signal)
        )(target.object))
      )
        return changed();
      const copy = await storage.content(target.object, target.object === baseId ? base.created_at.toISOString() : null, signal);
      if (copy.createdAt !== target.createdAt) return changed();
      const retained = await copyRetention(tx, baseId, copy, signal);
      if (!retained.ok) return retained;
      // Only immutable obsolete objects reach this effect. A request admitted before cancellation may finish;
      // neither restore nor a later schema change can reuse this name for current content.
      effectAttempted = true;
      await storage.remove(target.object, { backup: false, signal });
      if (!(await storage.absent(target.object, signal))) return fail(err.unavailable("The copy removal has not finished."));
      await completeCopy(tx, baseId, target, caller);
      return ok(true);
    });
  } finally {
    // This delivery alone crossed pending→unknown, and has sent no removal. It can prove non-execution even
    // when a Hold or revocation now refuses admission. Older unknown outcomes must never be downgraded.
    if (newlyStarted && !effectAttempted) await resetUnstartedContent(baseId, target.jobId, generation, claim);
  }
}

async function copyDestructionState(tx: SQL, baseId: string, target: CopyTarget, generation: number, confirmedBy: string) {
  const [row] = await tx<{ state: string }[]>`SELECT state FROM grids.content_destructions WHERE base_id=${baseId}::uuid
    AND job_id=${target.jobId}::uuid AND generation=${generation} AND selection=${JSON.stringify(target)}::text::jsonb
    AND created_by=${confirmedBy} AND archive_complete`;
  return row?.state;
}

/** Any current manager can record absence evidence and clean its stale placement. Existing content is never removed. */
export async function reconcileCopyDestruction(
  baseId: string,
  target: CopyTarget,
  generation: number,
  caller: BaseCaller,
  confirmedBy: string,
): Promise<Result<void>> {
  const signal = AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs);
  try {
    return await locked(baseId, caller, async (tx, baseId, base) => {
      if (base.generation !== generation) return changed();
      const state = await copyDestructionState(tx, baseId, target, generation, confirmedBy);
      if (state === "destroyed") return ok();
      if (state !== "unknown" || !(await host(signal).absent(target.object, signal)))
        return fail(err.conflict("The copy destruction is unresolved. Keep the copy locked and retry its job."));
      // Physical absence also permits idempotent cleanup of a placement left by an interrupted removal.
      await host(signal).remove(target.object, { backup: false, signal });
      await completeCopy(tx, baseId, target, caller);
      return ok();
    });
  } catch (error) {
    if (error instanceof GridsDbError || signal.aborted)
      return fail(err.unavailable("The copy result cannot be established right now. Keep it locked and retry reconciliation."));
    throw error;
  }
}

async function completeCopy(tx: SQL, baseId: string, target: CopyTarget, caller: BaseCaller) {
  await tx`UPDATE grids.content_destructions SET state='destroyed',destroyed_at=clock_timestamp(),updated_at=clock_timestamp(),
    resolved_by=${actorIdOf(caller.actor)} WHERE base_id=${baseId}::uuid AND job_id=${target.jobId}::uuid AND state='unknown'`;
  await audit.record(
    {
      action: "grids.content_destruction.copy",
      outcome: "allowed",
      actor: { userId: userFromActor(caller.actor)?.id },
      target: { type: "grids_v2_base", id: baseId },
      metadata: { jobId: target.jobId, actor: actorIdOf(caller.actor), metadataPreserved: true },
    },
    tx,
  );
}

export async function destroyContentTarget(
  baseId: string,
  generation: number,
  target: Extract<DestructionTarget, { kind: string }>,
  caller: BaseCaller,
  claim: DestructionClaim,
  signal: AbortSignal,
): Promise<Result<boolean>> {
  const budget = AbortSignal.any([signal, AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs)]);
  try {
    if (target.kind === "copy") return await destroyCopy(baseId, generation, target, caller, claim, budget);
    const input = { ...target.selection, generation };
    // Receipt reconciliation survives schema drift; its claim-bound storage completion must finish
    // before resolving uncertainty, just as on the any-manager recovery path.
    const reconciled = await reconcileAuditDestruction(baseId, input.jobId, caller, {
      generation,
      selection: target.selection,
      confirmedBy: actorIdOf(caller.actor),
      claim,
    });
    if (!reconciled.ok && reconciled.error.status >= 500) return reconciled;
    const completed = await locked(baseId, caller, async (tx, baseId, base): Promise<Result<boolean>> => {
      if (base.generation !== generation) return changed();
      const admitted = await checkDestructionClaim(tx, baseId, claim);
      if (!admitted.ok) return admitted;
      const state = await auditDestructionState(tx, baseId, input, actorIdOf(caller.actor));
      if (state === "superseded")
        return fail({
          code: "DESTRUCTION_SUPERSEDED",
          message: "The image selection was superseded. Review a new selection.",
          status: 409,
        });
      if (state !== "destroyed") return ok(false);
      // Reconciliation has finished storage without reapplying an obsolete schema envelope.
      return ok(true);
    });
    if (!completed.ok || completed.data) return completed;
    const prepared = await prepareAuditDestruction(baseId, input, caller, claim);
    if (!prepared.ok) return prepared;
    const begun = await beginAuditDestruction(baseId, input.jobId, caller, claim);
    if (!begun.ok) return begun;
    const erased = await eraseConfirmedAuditImages(baseId, input, caller, budget, claim, begun.data);
    return erased.ok ? ok(true) : erased;
  } catch (error) {
    // The worker owns shutdown recovery. Only this operation's own deadline is a storage refusal.
    signal.throwIfAborted();
    if (error instanceof GridsDbError || error instanceof z.ZodError || budget.aborted)
      return fail(err.unavailable("The content destruction result could not be established. Read the job result before retrying."));
    throw error;
  }
}
