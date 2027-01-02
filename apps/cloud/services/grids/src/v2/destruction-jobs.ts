import { lazySync, sql } from "@k2b/cloud";
import { lockAccessMutationAuthority, type RequestActor, requestCaller } from "@k2b/cloud/server";
import {
  accounts,
  actsForPersonId,
  audit,
  backgroundWork,
  logger,
  serviceAccountCredentials,
  serviceAccounts,
  startRuntimeHeartbeat,
  startRuntimeInterval,
  stopRuntimeResources,
} from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { Worker } from "@k2b/sync";
import type { SQL } from "bun";
import { z } from "zod";
import { app } from "../config";
import { advanceDestructionFence } from "../engine/destruction-fence";
import { type BaseCaller, baseTransaction, includingTrash, requireBase, scopeCap } from "./access";
import { destroyContentTarget, reconcileCopyDestruction } from "./content-destruction";
import {
  DESTRUCTION_LEASE_MS,
  DESTRUCTION_MAX_RECOVERIES,
  type Destruction,
  type DestructionInput,
  DestructionInputSchema,
} from "./destruction-contracts";
import { auditDestructionState, reconcileAuditDestruction } from "./destruction-state";
import { actorIdOf, ownActorIds, personIdOf } from "./people";
import { GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";
import { purgeRecord } from "./records";

const log = logger("grids:v2-destruction");
/** Whoever confirmed the job left, or their account or key ended. The message is all that a manager sees of it. */
const confirmerGone = fail({
  code: "DESTRUCTION_CONFIRMER_GONE",
  message:
    "The account or the API key that confirmed this removal may not run it any more. Whoever confirmed it can start it again. Another manager can cancel it and confirm a new one.",
  status: 403,
});
const delivery = { ackWaitMs: DESTRUCTION_LEASE_MS, maxAttempts: DESTRUCTION_MAX_RECOVERIES, maxInFlight: 1, backoffMs: [1000, 5000] };
const jobs = lazySync((sync) => sync.job<{ id: string; attempt: number }>({ id: "grids:v2-destruction", delivery }));
// Only identity coordinates and the originating credential's ceiling. No token, grant, role or user snapshot.
const AuthoritySchema = z.object({
  actor: z.discriminatedUnion("type", [
    z.object({ type: z.literal("user"), id: z.uuid() }),
    z.object({
      type: z.literal("service_account"),
      id: z.uuid(),
      scopes: z.array(z.string()).nullable(),
      credentialId: z.uuid().nullish(),
    }),
  ]),
  subject: z.discriminatedUnion("type", [
    z.object({ type: z.literal("user"), userId: z.uuid(), delegatedByServiceAccountId: z.uuid().nullable().optional() }),
    z.object({ type: z.literal("service_account"), serviceAccountId: z.uuid() }),
  ]),
});
type Authority = z.infer<typeof AuthoritySchema>;
export type DestructionRow = {
  id: string;
  base_id: string;
  generation: number;
  selection: DestructionInput;
  authority: Authority;
  created_by: string;
  status: Destruction["status"];
  attempt: number;
  fence: string | number;
  recoveries: number;
  results: Destruction["items"];
  error: string | null;
  dispatched_at: Date | null;
  heartbeat_at: Date;
  created_at: Date;
  updated_at: Date;
};
// Leaving an admitted step cannot prove whether its external effect committed.
const interruptedResults = (results: Destruction["items"]): Destruction["items"] =>
  results.map((item) => (item.state === "running" ? { ...item, state: "unknown" } : item));
const interruptedResultsSql = (db: SQL) => db`(SELECT jsonb_agg(
  CASE WHEN item->>'state'='running' THEN item || '{"state":"unknown"}'::jsonb ELSE item END ORDER BY n)
  FROM jsonb_array_elements(results) WITH ORDINALITY AS r(item,n))`;
type Context = { signal: AbortSignal; heartbeat(): Promise<void>; resubmit?(options: { delayMs: number }): void };
const view = (row: DestructionRow): Destruction => ({
  id: row.id,
  baseId: row.base_id,
  generation: row.generation,
  status: row.status,
  attempt: row.attempt,
  items: row.results,
  error: row.error,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});
export const loadDestruction = async (id: string, db: SQL = sql): Promise<DestructionRow | undefined> =>
  z.uuid().safeParse(id).success ? (await db<DestructionRow[]>`SELECT * FROM grids.destruction_jobs WHERE id=${id}::uuid`)[0] : undefined;

/** Neither a person who is locked or expired nor an account of theirs goes on with a stored job. */
const activePerson = async (id: string) => {
  const [active] = await sql`SELECT 1 FROM auth.users
    WHERE id=${id}::uuid AND status='active' AND (account_expires IS NULL OR account_expires>statement_timestamp())`;
  return active ? accounts.users.get({ id }) : null;
};

/**
 * Durable jobs have no request credential. Rebuild the identity before every step and check its live grant under each
 * transaction lock. An account counts only while it is active, and with it the API key that confirmed the job: a key that
 * ended or may do less by now starts nothing more. Null if nobody stands behind the job any more.
 */
async function currentCaller({
  authority: stored,
  confirmedBy,
}: {
  authority: Authority;
  confirmedBy: string;
}): Promise<BaseCaller | null> {
  const { actor, subject } = stored;
  const job = { destruction: true, confirmedBy, actorId: `${actor.type === "user" ? "account" : actor.type}:${actor.id}` } as const;
  if (actor.type === "user") {
    if (subject.type !== "user" || subject.userId !== actor.id || subject.delegatedByServiceAccountId) return null;
    const user = await activePerson(actor.id);
    return user && { ...job, actor: { kind: "user", user }, accessSubject: subject };
  }
  // An empty list opens nothing. A job from before the changeover to one account for each key may still have one, which
  // meant everything for the key of a person, or it does not say which key confirmed it (`null` says that there was
  // none). It fails visibly, and a retry stores the new sign-in.
  if (actor.scopes?.length === 0 || actor.credentialId === undefined) return null;
  const account = await serviceAccounts.get({ id: actor.id });
  if (!account || !(await serviceAccounts.isActive({ id: actor.id }))) return null;
  const limited = (scopes: string[] | null): Extract<RequestActor, { kind: "service_account" }> => ({
    kind: "service_account",
    serviceAccount: account,
    delegatedUser: null,
    scopes: scopes ?? [],
    ...(scopes === null ? { unscoped: true as const } : {}),
    credentialId: actor.credentialId ?? null,
  });
  if (actor.credentialId) {
    const key = await serviceAccountCredentials.getOverview({ id: actor.credentialId });
    if (key?.state !== "active" || key.serviceAccountId !== account.id || scopeCap(limited(key.scopes)) !== "admin") return null;
  }
  const personId = actsForPersonId(account);
  if (personId === null)
    return subject.type === "service_account" && subject.serviceAccountId === account.id
      ? { ...job, actor: limited(actor.scopes), accessSubject: subject }
      : null;
  if (subject.type !== "user" || subject.userId !== personId) return null;
  const person = await activePerson(personId);
  return (
    person && {
      ...job,
      actor: { ...limited(actor.scopes), delegatedUser: person },
      // With the account, so that every transaction of the job also sees it end.
      accessSubject: { type: "user", userId: person.id, delegatedByServiceAccountId: account.id },
    }
  );
}

async function managed<T>(
  baseId: string,
  caller: BaseCaller,
  use: (tx: SQL, baseId: string, base: { generation: number; object: string }) => Promise<Result<T>>,
  includeTrash = false,
): Promise<Result<T>> {
  if (!z.uuid().safeParse(baseId).success) return fail(err.notFound("Base"));
  return baseTransaction(async (tx): Promise<Result<T>> => {
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
    const [base] = await tx<
      { generation: number; object: string; purge_started_at: Date | null }[]
    >`SELECT generation,coalesce(object,id::text) AS object,purge_started_at
      FROM grids.bases WHERE id=${baseId}::uuid AND (${includeTrash} OR deleted_at IS NULL) FOR UPDATE`;
    const admitted = base ? await requireBase(baseId, caller, "admin", tx, includeTrash ? includingTrash : undefined) : null;
    if (!base || !admitted) return fail(err.notFound("Base"));
    if (!admitted.id) return fail(err.forbidden("This needs Manage."));
    baseId = admitted.id;
    if (base.purge_started_at) return fail(err.conflict("The base is being removed."));
    return use(tx, baseId, base);
  });
}
const recordAudit = (tx: SQL, base: string, id: string, caller: BaseCaller, action: string) =>
  audit.record(
    {
      action: `grids.destruction.${action}`,
      outcome: "allowed",
      actor: { userId: personIdOf(caller) },
      target: { type: "grids_v2_base", id: base },
      metadata: { jobId: id, actor: actorIdOf(caller), scope: "confirmed_targets" },
    },
    tx,
  );

const authorityOf = (caller: BaseCaller): Authority => {
  if ("destruction" in caller) throw new Error("A stored destruction job confirms no other job");
  const { account, credential } = requestCaller(caller.authority);
  return {
    actor:
      account.kind === "person"
        ? { type: "user", id: account.id }
        : {
            type: "service_account",
            id: account.id,
            // `null` for a key without scopes. An empty list allows nothing and must stay one, as without any sign-in.
            scopes: credential ? credential.scopes : [],
            // Only an API key is checked again before each step. An OAuth client is none.
            credentialId: credential?.kind === "api_key" ? credential.id : null,
          },
    subject: caller.accessSubject,
  };
};

/** The PG selection and audit commit before NATS receives an ID-only wakeup. Idempotency outlives queue retention. */
export async function createDestruction(baseId: string, input: DestructionInput, caller: BaseCaller): Promise<Result<Destruction>> {
  const authority = authorityOf(caller);
  const result = await managed(baseId, caller, async (tx, baseId, base): Promise<Result<Destruction>> => {
    const parsed = DestructionInputSchema.safeParse(input);
    if (!parsed.success) return fail(err.badInput("Select 1–20 distinct reviewed targets and a job UUID."));
    const existing = await loadDestruction(parsed.data.id, tx);
    if (existing)
      return existing.base_id === baseId.toLowerCase() &&
        (await ownActorIds(caller, tx)).includes(existing.created_by) &&
        (
          await tx`SELECT 1 FROM grids.destruction_jobs WHERE id=${parsed.data.id}::uuid AND selection=${JSON.stringify(parsed.data)}::text::jsonb`
        ).length > 0
        ? ok(view(existing))
        : fail(err.conflict("This job ID is already bound to another selection."));
    if (base.generation !== parsed.data.generation) return fail(err.conflict("The base changed. Review the drafts again."));
    const [active] =
      await tx`SELECT id FROM grids.destruction_jobs WHERE base_id=${baseId}::uuid AND status IN ('queued','running','cancelling') LIMIT 1`;
    if (active) return fail(err.conflict("Finish or cancel the current destruction job first."));
    const results = parsed.data.items.map((item) => ({ ...item, state: "pending", error: null }));
    const [row] = await tx<
      DestructionRow[]
    >`INSERT INTO grids.destruction_jobs(id,base_id,generation,selection,authority,created_by,status,results)
      VALUES(${parsed.data.id}::uuid,${baseId}::uuid,${base.generation},${JSON.stringify(parsed.data)}::text::jsonb,
        ${JSON.stringify(authority)}::text::jsonb,${actorIdOf(caller)},'queued',${JSON.stringify(results)}::text::jsonb) RETURNING *`;
    await recordAudit(tx, baseId, parsed.data.id, caller, "confirm");
    return ok(view(row!));
  });
  if (!result.ok) return result;
  await submitDestruction(result.data.id);
  return getDestruction(baseId, result.data.id, caller);
}

/** A bounded status snapshot; current Manage protects record metadata and all other managers can recover the job. */
export async function getDestruction(baseId: string, id: string, caller: BaseCaller): Promise<Result<Destruction>> {
  if (!z.uuid().safeParse(baseId).success || !z.uuid().safeParse(id).success) return fail(err.notFound("Destruction job"));
  const row = await loadDestruction(id);
  const admitted = await requireBase(baseId, caller, "admin", sql, includingTrash);
  if (!admitted) return fail(err.notFound("Base"));
  if (!admitted.id) return fail(err.forbidden("This needs Manage."));
  return row?.base_id === admitted.id ? ok(view(row)) : fail(err.notFound("Destruction job"));
}

/** Recover a terminal content item from durable evidence; never repeat logical destruction. */
export async function reconcileDestructionItem(
  baseId: string,
  id: string,
  index: number,
  caller: BaseCaller,
): Promise<Result<Destruction>> {
  if (!Number.isSafeInteger(index) || index < 0 || index >= 20) return fail(err.badInput("Invalid destruction item."));
  const found = await getDestruction(baseId, id, caller);
  if (!found.ok) return found;
  if (!["failed", "cancelled", "done"].includes(found.data.status))
    return fail(err.conflict("Stop the active job before reconciling its content."));
  const item = found.data.items[index];
  if (!item || !("kind" in item)) return fail(err.badInput("Select a retained-copy or audit-image item."));
  const original = await loadDestruction(id);
  if (!original || original.base_id !== baseId.toLowerCase()) return fail(err.notFound("Destruction job"));
  const reconciled =
    item.kind === "copy"
      ? await reconcileCopyDestruction(
          baseId,
          { kind: item.kind, jobId: item.jobId, object: item.object, createdAt: item.createdAt },
          found.data.generation,
          caller,
          original.created_by,
        )
      : await reconcileAuditDestruction(baseId, item.selection.jobId, caller, {
          generation: found.data.generation,
          selection: item.selection,
          confirmedBy: original.created_by,
        });
  if (!reconciled.ok) return reconciled;
  return managed(baseId, caller, async (tx, baseId, base) => {
    const row = await loadDestruction(id, tx);
    if (!row || row.base_id !== baseId.toLowerCase()) return fail(err.notFound("Destruction job"));
    if (base.generation !== row.generation || !["failed", "cancelled", "done"].includes(row.status))
      return fail(err.conflict("The job changed. Read its current result."));
    if (row.results[index]!.state === "done") return ok(view(row));
    const state =
      item.kind === "audit_images"
        ? await auditDestructionState(tx, baseId, { ...item.selection, generation: row.generation }, row.created_by)
        : "destroyed";
    if (state !== "destroyed" && state !== "superseded") return fail(err.conflict("The content result is still unresolved."));
    const error =
      state === "superseded"
        ? { code: "DESTRUCTION_SUPERSEDED", message: "The image selection was superseded. Review a new selection.", status: 409 }
        : null;
    const results = interruptedResults(row.results).map((current, position) =>
      position === index ? { ...current, state: state === "destroyed" ? ("done" as const) : ("failed" as const), error } : current,
    );
    const complete = results.every((result) => result.state === "done");
    const [saved] = await tx<DestructionRow[]>`UPDATE grids.destruction_jobs SET results=${JSON.stringify(results)}::text::jsonb,
      status=${complete ? "done" : state === "superseded" ? "failed" : row.status},
      error=${complete ? null : (error?.code ?? row.error)},updated_at=clock_timestamp() WHERE id=${id}::uuid RETURNING *`;
    await recordAudit(tx, baseId, id, caller, complete ? "complete" : "reconcile");
    return ok(view(saved!));
  });
}

/** Cancellation first commits its PG fence, then fences the external object before reporting a settled cancellation. */
export async function cancelDestruction(baseId: string, id: string, caller: BaseCaller): Promise<Result<Destruction>> {
  if (!z.uuid().safeParse(id).success) return fail(err.notFound("Destruction job"));
  const result = await managed(
    baseId,
    caller,
    async (tx, baseId): Promise<Result<void>> => {
      const row = await loadDestruction(id, tx);
      if (!row || row.base_id !== baseId.toLowerCase()) return fail(err.notFound("Destruction job"));
      if (["done", "cancelled"].includes(row.status)) return ok();
      if (row.status === "failed") {
        const [active] = await tx`SELECT id FROM grids.destruction_jobs WHERE base_id=${baseId}::uuid
          AND id<>${id}::uuid AND status IN ('queued','running','cancelling') LIMIT 1`;
        if (active) return fail(err.conflict("Another destruction job is active. Finish or cancel it first."));
      }
      if (row.status !== "cancelling") {
        await tx`UPDATE grids.destruction_jobs SET status='cancelling',fence=fence+1,error=NULL,updated_at=clock_timestamp()
        WHERE id=${id}::uuid`;
        await recordAudit(tx, baseId, id, caller, "cancel");
      }
      return ok();
    },
    true,
  );
  if (!result.ok) return result;
  await finishCancellation(id);
  return getDestruction(baseId, id, caller);
}

/**
 * Only whoever confirmed the exact unfinished selection may resume it: for a person also the browser and every program
 * with all their rights. The confirmation keeps its name, the limit of the new sign-in counts, and current Manage is
 * checked again.
 */
export async function retryDestruction(baseId: string, id: string, caller: BaseCaller): Promise<Result<Destruction>> {
  if (!z.uuid().safeParse(id).success) return fail(err.notFound("Destruction job"));
  const result = await managed(baseId, caller, async (tx, baseId, base): Promise<Result<void>> => {
    const row = await loadDestruction(id, tx);
    if (!row || row.base_id !== baseId.toLowerCase()) return fail(err.notFound("Destruction job"));
    if (!(await ownActorIds(caller, tx)).includes(row.created_by))
      return fail(err.forbidden("Only whoever confirmed this removal can start it again. Cancel it and confirm a new one."));
    if (row.generation !== base.generation) return fail(err.conflict("The base changed. Review the drafts again."));
    if (row.status === "queued" || row.status === "running" || row.status === "done") return ok();
    if (row.status === "cancelling") return fail(err.conflict("Cancellation has not settled. Retry cancellation first."));
    const [active] =
      await tx`SELECT id FROM grids.destruction_jobs WHERE base_id=${baseId}::uuid AND status IN ('queued','running','cancelling') LIMIT 1`;
    if (active) return fail(err.conflict("Another destruction job is active."));
    const results = interruptedResults(row.results).map((item) =>
      item.state === "done" || item.state === "unknown" ? item : { ...item, state: "pending", error: null },
    );
    // The limit of the credential that retries counts from here on, not the one that was stored with the first attempt.
    await tx`UPDATE grids.destruction_jobs SET status='queued',attempt=attempt+1,fence=fence+1,recoveries=0,error=NULL,
      authority=${JSON.stringify(authorityOf(caller))}::text::jsonb,results=${JSON.stringify(results)}::text::jsonb,dispatched_at=NULL,heartbeat_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=${id}::uuid`;
    await recordAudit(tx, baseId, id, caller, "retry");
    return ok();
  });
  if (!result.ok) return result;
  await submitDestruction(id);
  return getDestruction(baseId, id, caller);
}

/** Lost submission or stream retention is repaired from PG. A NATS key alone never authorizes or completes work. */
export async function submitDestruction(id: string): Promise<void> {
  const [row] = await sql<DestructionRow[]>`UPDATE grids.destruction_jobs SET dispatched_at=clock_timestamp(),fence=fence+1
    WHERE id=${id}::uuid AND status='queued' AND (dispatched_at IS NULL OR dispatched_at<clock_timestamp()-${DESTRUCTION_LEASE_MS}*interval '1 millisecond') RETURNING *`;
  if (!row) return;
  try {
    // A replacement wakeup gets a fresh bounded key even if stream retention lost an earlier publication.
    // PG claims and exact purge intents provide permanent idempotency, independent of broker coalescing.
    await jobs().submit({ key: `${row.id}:${row.attempt}:${row.fence}`, input: { id: row.id, attempt: row.attempt }, coalesce: true });
  } catch (error) {
    await sql`UPDATE grids.destruction_jobs SET status='failed',error='queue_unavailable',dispatched_at=NULL,
      results=${interruptedResultsSql(sql)},updated_at=clock_timestamp()
      WHERE id=${id}::uuid AND status='queued' AND attempt=${row.attempt}`;
    log.warn("Destruction submission failed; its durable result offers retry", {
      id,
      name: error instanceof Error ? error.name : typeof error,
    });
  }
}

const openObject = (object: string) =>
  new PlatformHost(
    async () => Number(await app.settings.get("grids.base_bytes")),
    AbortSignal.timeout(GRIDS_RSQL_BUDGETS.statementMs),
  ).open(object);
async function finishCancellation(id: string): Promise<void> {
  const row = await loadDestruction(id);
  if (row?.status !== "cancelling") return;
  try {
    await sql.begin(async (tx) => {
      const [base] = await tx<
        { object: string; generation: number }[]
      >`SELECT coalesce(object,id::text) AS object,generation FROM grids.bases WHERE id=${row.base_id}::uuid FOR UPDATE`;
      const current = await loadDestruction(id, tx);
      if (current?.status !== "cancelling") return;
      // Restore retires the previous object atomically before switching the directory. Its write guard
      // fences delayed envelopes; a removed base also cannot admit another step. Preserve uncertain results.
      if (base && base.generation === current.generation)
        await advanceDestructionFence(await openObject(base.object), { id, fence: Number(current.fence) });
      const children = JSON.stringify(
        current.selection.items.flatMap((item) =>
          "kind" in item
            ? [
                {
                  job_id: item.kind === "copy" ? item.jobId : item.selection.jobId,
                  selection: item.kind === "copy" ? item : item.selection,
                },
              ]
            : [],
        ),
      );
      await tx`UPDATE grids.content_destructions d SET state='cancelled',resolved_by=${`job:${id}`},updated_at=clock_timestamp()
        FROM jsonb_to_recordset(${children}::text::jsonb) AS t(job_id uuid,selection jsonb)
        WHERE d.base_id=${current.base_id}::uuid AND d.job_id=t.job_id AND d.selection=t.selection
        AND d.created_by=${current.created_by} AND d.generation=${current.generation} AND d.state='pending'`;
      const states = await tx<{ job_id: string; state: string }[]>`SELECT d.job_id,d.state FROM grids.content_destructions d
        JOIN jsonb_to_recordset(${children}::text::jsonb) AS t(job_id uuid,selection jsonb) ON d.job_id=t.job_id AND d.selection=t.selection
        WHERE d.base_id=${current.base_id}::uuid AND d.created_by=${current.created_by} AND d.generation=${current.generation}`;
      const results = interruptedResults(current.results).map((item) => {
        if (!("kind" in item) || item.state === "done") return item;
        const child = item.kind === "copy" ? item.jobId : item.selection.jobId;
        const state = states.find((row) => row.job_id === child.toLowerCase())?.state;
        // Effects require a durable child intent. Missing or cancelled pending children prove no effect
        // was admitted, even before the parent checkpoint. Superseded envelopes cannot execute anymore.
        if (state === undefined || state === "cancelled") return { ...item, state: "pending" as const, error: null };
        if (state === "superseded")
          return {
            ...item,
            state: "failed" as const,
            error: { code: "DESTRUCTION_SUPERSEDED", message: "The image selection was superseded. Review a new selection.", status: 409 },
          };
        return state === "unknown" || state === "destroyed" ? { ...item, state: "unknown" as const } : item;
      });
      await tx`UPDATE grids.destruction_jobs SET status='cancelled',results=${JSON.stringify(results)}::text::jsonb,
        error=NULL,updated_at=clock_timestamp() WHERE id=${id}::uuid AND status='cancelling' AND fence=${Number(current.fence)}`;
    });
  } catch (error) {
    await sql`UPDATE grids.destruction_jobs SET error='cancellation_unknown',heartbeat_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=${id}::uuid AND status='cancelling'`;
    log.warn("Destruction cancellation needs recovery", { id, name: error instanceof Error ? error.name : typeof error });
  }
}

export async function runDestruction(id: string, attempt: number, context: Context): Promise<void> {
  context.signal.throwIfAborted();
  const [row] = await sql<DestructionRow[]>`UPDATE grids.destruction_jobs SET status='running',fence=fence+1,
    recoveries=recoveries+CASE WHEN status='running' THEN 1 ELSE 0 END,heartbeat_at=clock_timestamp(),updated_at=clock_timestamp(),error=NULL
    WHERE id=${id}::uuid AND attempt=${attempt} AND recoveries<${DESTRUCTION_MAX_RECOVERIES}
      AND (status='queued' OR status='running' AND heartbeat_at<clock_timestamp()-${DESTRUCTION_LEASE_MS}*interval '1 millisecond') RETURNING *`;
  if (!row) {
    const active = await loadDestruction(id);
    if (active?.status === "running" && active.attempt === attempt) context.resubmit?.({ delayMs: DESTRUCTION_LEASE_MS });
    return;
  }
  const fence = Number(row.fence);
  const stop = new AbortController();
  const signal = AbortSignal.any([context.signal, stop.signal]);
  const heartbeat = startRuntimeHeartbeat({
    intervalMs: DESTRUCTION_LEASE_MS / 3,
    run: async () => {
      const renewed = await sql`UPDATE grids.destruction_jobs SET heartbeat_at=clock_timestamp()
      WHERE id=${id}::uuid AND status='running' AND attempt=${attempt} AND fence=${fence} RETURNING id`;
      if (!renewed.length) {
        stop.abort();
        return;
      }
      await context.heartbeat();
    },
    onError: (error) => stop.abort(error),
  });
  const results = interruptedResults(row.results);
  try {
    const selection = DestructionInputSchema.parse(row.selection);
    const authority = AuthoritySchema.parse(row.authority);
    for (let index = 0; index < selection.items.length; index++) {
      signal.throwIfAborted();
      if (results[index]!.state === "done") continue;
      const item = selection.items[index]!;
      // Retrying work does not resolve an earlier uncertain effect. Keep it visible until receipt-backed success.
      const unresolved = ["unknown", "running"].includes(results[index]!.state);
      results[index] = { ...item, state: unresolved ? "unknown" : "running", error: unresolved ? results[index]!.error : null };
      const started =
        await sql`UPDATE grids.destruction_jobs SET results=${JSON.stringify(results)}::text::jsonb,updated_at=clock_timestamp()
        WHERE id=${id}::uuid AND status='running' AND attempt=${attempt} AND fence=${fence} RETURNING id`;
      if (!started.length) return;
      const caller = await currentCaller({ authority, confirmedBy: row.created_by });
      const result = caller
        ? "kind" in item
          ? await destroyContentTarget(row.base_id, row.generation, item, caller, { id, attempt, fence, item: index }, signal)
          : await purgeRecord(
              row.base_id,
              item.table,
              item.recordId,
              {
                revision: item.revision,
                review: { generation: row.generation, tableId: item.tableId, deletionId: item.deletionId },
              },
              caller,
              { id, attempt, fence, item: index },
            )
        : confirmerGone;
      // The external ledger can cross unknown after the worker's running checkpoint. A later refusal never
      // resolves it. Superseded is positive non-execution evidence, so it may settle an earlier unknown item.
      const child = "kind" in item ? (item.kind === "copy" ? item.jobId : item.selection.jobId) : null;
      const childSelection = "kind" in item ? (item.kind === "copy" ? item : item.selection) : null;
      const external = child
        ? (
            await sql<{ state: string }[]>`SELECT state FROM grids.content_destructions
        WHERE base_id=${row.base_id}::uuid AND job_id=${child}::uuid AND generation=${row.generation}
          AND created_by=${row.created_by} AND selection=${JSON.stringify(childSelection)}::text::jsonb`
          )[0]?.state
        : undefined;
      const uncertain = external === "unknown" || external === "destroyed" || (unresolved && external !== "superseded");
      if (result.ok && result.data === false) {
        // Content metadata is archived one bounded page per delivery. No incomplete sub-target is done.
        results[index] = { ...item, state: uncertain ? "unknown" : "pending", error: null };
        signal.throwIfAborted();
        await sql`UPDATE grids.destruction_jobs SET status='queued',results=${JSON.stringify(results)}::text::jsonb,
          dispatched_at=NULL,updated_at=clock_timestamp() WHERE id=${id}::uuid AND status='running' AND attempt=${attempt} AND fence=${fence}`;
        // A new durable wakeup/key also bounds broker attempts independently for each archive page.
        await submitDestruction(id);
        return;
      }
      results[index] = {
        ...item,
        state: result.ok ? "done" : uncertain || result.error.status >= 500 ? "unknown" : "failed",
        error: result.ok ? null : result.error,
      };
      // Lower services may turn an interrupted transport into a normal refusal. Shutdown must requeue
      // through the catch below; retain any confirmed success and uncertainty before that checkpoint.
      signal.throwIfAborted();
      const saved = await sql`UPDATE grids.destruction_jobs SET results=${JSON.stringify(results)}::text::jsonb,
        status=${result.ok ? "running" : "failed"},error=${result.ok ? null : result.error.code},updated_at=clock_timestamp()
        WHERE id=${id}::uuid AND status='running' AND attempt=${attempt} AND fence=${fence} RETURNING id`;
      if (!saved.length || !result.ok) return;
    }
    signal.throwIfAborted();
    await sql.begin(async (tx) => {
      const completed = await tx`UPDATE grids.destruction_jobs SET status='done',error=NULL,updated_at=clock_timestamp()
        WHERE id=${id}::uuid AND status='running' AND attempt=${attempt} AND fence=${fence} RETURNING id`;
      if (completed.length)
        await audit.record(
          {
            action: "grids.destruction.complete",
            outcome: "allowed",
            target: { type: "grids_v2_base", id: row.base_id },
            metadata: { jobId: id, confirmedBy: row.created_by, scope: "confirmed_targets", items: results.length },
          },
          tx,
        );
    });
  } catch (error) {
    // A lost completion or unclassified failure never silently clears the uncertain per-item result.
    const exhausted = row.recoveries >= DESTRUCTION_MAX_RECOVERIES;
    const status = context.signal.aborted && !exhausted ? "queued" : "failed";
    const uncertain = interruptedResults(results);
    await sql`UPDATE grids.destruction_jobs SET status=${status},results=${JSON.stringify(uncertain)}::text::jsonb,
      error=${context.signal.aborted ? (exhausted ? "claim_lost" : "worker_stopped") : "step_unknown"},dispatched_at=NULL,updated_at=clock_timestamp()
      WHERE id=${id}::uuid AND status='running' AND attempt=${attempt} AND fence=${fence}`;
    if (context.signal.aborted) throw error;
    log.warn("Destruction stopped with a durable partial result", { id, name: error instanceof Error ? error.name : typeof error });
  } finally {
    heartbeat.stop();
  }
}

/** One indexed page, no scan of completed history and no per-record status queries. */
export async function reconcileDestructions(signal = new AbortController().signal): Promise<void> {
  const rows = await sql<DestructionRow[]>`SELECT * FROM grids.destruction_jobs WHERE status IN ('queued','running','cancelling')
    AND (status='cancelling' OR status='queued' AND (dispatched_at IS NULL OR dispatched_at<clock_timestamp()-${DESTRUCTION_LEASE_MS}*interval '1 millisecond')
      OR status='running' AND heartbeat_at<clock_timestamp()-${DESTRUCTION_LEASE_MS}*interval '1 millisecond') ORDER BY heartbeat_at,id LIMIT 20`;
  for (const row of rows) {
    signal.throwIfAborted();
    if (backgroundWork.paused()) return;
    if (row.status === "cancelling") {
      await finishCancellation(row.id);
      continue;
    }
    if (row.status === "running") {
      await sql`UPDATE grids.destruction_jobs SET status=${row.recoveries + 1 >= DESTRUCTION_MAX_RECOVERIES ? "failed" : "queued"},
        error='claim_lost',fence=fence+1,recoveries=recoveries+1,dispatched_at=NULL,updated_at=clock_timestamp(),
        results=${interruptedResultsSql(sql)}
        WHERE id=${row.id}::uuid AND status='running' AND fence=${Number(row.fence)}
          AND heartbeat_at<clock_timestamp()-${DESTRUCTION_LEASE_MS}*interval '1 millisecond'`;
    }
    await submitDestruction(row.id);
  }
}

let worker: Worker | undefined;
let recovery: ReturnType<typeof startRuntimeInterval> | undefined;
export async function startV2Destructions(): Promise<void> {
  if (worker) return;
  worker = await jobs().process(
    {
      concurrency: 1,
      onError: async ({ context }) => {
        if (context.attempt < delivery.maxAttempts) return { action: "retry" };
        await sql`UPDATE grids.destruction_jobs SET status='failed',error=coalesce(error,'worker_stopped'),
        results=${interruptedResultsSql(sql)},updated_at=clock_timestamp()
      WHERE id=${context.input.id}::uuid AND attempt=${context.input.attempt} AND (status='queued'
        OR status='running' AND heartbeat_at<clock_timestamp()-${DESTRUCTION_LEASE_MS}*interval '1 millisecond')`;
        return { action: "dead_letter", reason: "destruction_stopped" };
      },
    },
    async (context) => {
      const input = z.object({ id: z.uuid(), attempt: z.number().int().positive() }).parse(context.input);
      await runDestruction(input.id, input.attempt, context);
    },
  );
  recovery = startRuntimeInterval({
    intervalMs: DESTRUCTION_LEASE_MS,
    run: reconcileDestructions,
    runNow: false,
    onError: (error) => log.warn("Destruction recovery needs another tick", { name: error instanceof Error ? error.name : typeof error }),
  });
  try {
    await reconcileDestructions();
  } catch (error) {
    await stopV2Destructions();
    throw error;
  }
}
export async function stopV2Destructions(): Promise<void> {
  const current = worker;
  worker = undefined;
  current?.stop();
  const timer = recovery;
  recovery = undefined;
  await stopRuntimeResources([
    async () => {
      await timer?.stop();
    },
    async () => {
      await current?.drain({ timeoutMs: DESTRUCTION_LEASE_MS });
    },
  ]);
}
