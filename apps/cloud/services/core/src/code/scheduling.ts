import { sql } from "@k2b/cloud";
import { aiLive } from "@k2b/cloud/ai/live";
import { CODE_REQUEST_LIMITS, type CodeRouteResponse, CodeRouteResponseSchema } from "@k2b/cloud/code";
import { type CodeRunTokenClaims, signCodeRunToken } from "@k2b/cloud/code/run-token";
import type { RunnerLease, RunnerOutcome } from "@k2b/cloud/code/runner";
import { CodeCheckedVersionManifestSchema } from "@k2b/cloud/contracts";
import { AppEventEnvelopeSchema, withAppEventAccount } from "@k2b/cloud/contracts/app-events";
import { ratelimit } from "@k2b/cloud/server";
import { audit, coreSettings } from "@k2b/cloud/services";
import { approvalArgsDigest } from "@k2b/cloud/services/approvals";
import type { SQL } from "bun";
import { type CodeContext, CodeDataError, codePerson } from "./access";
import { codeAdmissionLock } from "./admission";
import { requireCodeRunFence } from "./bridge";
import { checkCodeEventBeforeRun } from "./event-access";
import { closeCodeOutput, openCodeOutput, persistCodeOutput, renewCodeOutput } from "./output";
import { checkCodeOwnerBeforeRun } from "./owner-check";
import { type CodeResourceContext, requireCodeEdit } from "./permissions";
import {
  CODE_RUN_HEARTBEAT_MS,
  CODE_RUN_LEASE_MS,
  CODE_SCHEDULE_TICK_RETENTION_MS,
  type CodeRunLimits,
  type CodeRunnerMetrics,
  type CodeScheduleTick,
  type CodeStartRequest,
  CodeStartRequestSchema,
  type CodeStartResult,
} from "./scheduling-contracts";
import { codeSettings } from "./settings";
import { findCode, insertCodeRun, lockCode } from "./store";
import { CodeVersionError, requireCodeVersionApproval } from "./versions";

export async function readCodeRunLimits(): Promise<CodeRunLimits> {
  return {
    perCode: await codeSettings.get("core.code.concurrency_per_code"),
    perOwner: await codeSettings.get("core.code.concurrency_per_owner"),
    wallMs: await codeSettings.get("core.code.wall_clock_ms"),
    attempts: await codeSettings.get("core.code.automatic_attempts"),
  };
}

type ScheduledTick = Omit<CodeScheduleTick, "versionId"> & { versionId?: string; cron?: string; at?: string; timeZone?: string };

async function enqueue(
  input: {
    codeId: string;
    entrypoint: string;
    requestKey: string;
    input: unknown;
    rerunOf?: string;
    tick?: ScheduledTick;
    initiator?: { userId: string; requestId?: string };
  },
  db: SQL,
): Promise<CodeStartResult | null> {
  await db`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
  const code = await lockCode(input.codeId, db);
  const requestDigest = approvalArgsDigest({
    entrypoint: input.entrypoint,
    input: input.input,
    ...(input.rerunOf ? { rerunOf: input.rerunOf } : {}),
  });
  const [receipt] = await db<{ run_id: string; request_digest: string | null }[]>`SELECT run_id,request_digest FROM code.run_requests
    WHERE code_id=${code.id} AND request_key=${input.requestKey}`;
  if (receipt) {
    if (receipt.request_digest !== requestDigest) throw new CodeDataError("CONFLICT", "Idempotency key was used for a different request.");
    return { runId: receipt.run_id, duplicate: true };
  }
  if (input.tick && (code.state !== "active" || (input.tick.versionId !== undefined && code.activeVersionId !== input.tick.versionId)))
    return null;
  if (code.state !== "active" || !code.activeVersionId) throw new CodeDataError("CONFLICT", "Code is not active.");
  const [version] = await db<{ manifest: unknown }[]>`SELECT manifest FROM code.versions WHERE id=${code.activeVersionId}::uuid`;
  const manifest = CodeCheckedVersionManifestSchema.parse(version?.manifest);
  const entry = manifest.entrypoints.find(
    (entry) => entry.entrypoint === input.entrypoint && entry.kind !== "route" && (!input.tick || entry.kind === "schedule"),
  );
  if (!entry) {
    if (input.tick) return null;
    throw new CodeDataError("BAD_INPUT", "Unknown Code entrypoint.");
  }
  if (entry.kind === "event" && !input.tick && !input.rerunOf)
    throw new CodeDataError("BAD_INPUT", "Event entrypoints only accept platform deliveries.");
  const defaultTimeZone = await coreSettings.get<string>("app.timezone", { cacheMissDb: db });
  const timeZone = entry.timeZone ?? defaultTimeZone;
  if (input.tick?.cron !== undefined && (input.tick.cron !== entry.cron || (input.tick.timeZone ?? defaultTimeZone) !== timeZone))
    return null;
  if (input.tick?.at !== undefined && (input.tick.at !== entry.at || (input.tick.timeZone ?? defaultTimeZone) !== timeZone)) return null;
  if (input.tick && entry.at) {
    if (input.tick.slot.toISOString() !== new Date(entry.at).toISOString()) return null;
    const [ready] = await db<{ due: boolean }[]>`SELECT ${input.tick.slot}<=clock_timestamp() AS due`;
    if (!ready?.due) return null;
  }
  let historicalRerun = false;
  let eventServiceAccountId: string | null = null;
  let scheduledAt = input.tick?.slot ?? null;
  if (input.rerunOf) {
    const [original] = await db<
      { id: string; input: unknown; historical: boolean; scheduled_at: Date | null; event_service_account_id: string | null }[]
    >`SELECT id,input,scheduled_at,event_service_account_id,EXISTS(SELECT FROM code.run_requests WHERE run_id=code.runs.id AND request_key LIKE 'historical:%') AS historical
      FROM code.runs WHERE id=${input.rerunOf}::uuid AND code_id=${code.id}
      AND entrypoint=${input.entrypoint} AND state='failed'`;
    if (!original) throw new CodeDataError("BAD_INPUT", "Only a failed run of this Code and entrypoint can run again.");
    scheduledAt = original.scheduled_at;
    if (entry.kind === "event" && approvalArgsDigest(original.input) !== approvalArgsDigest(input.input))
      throw new CodeDataError("BAD_INPUT", "Event reruns must preserve the original envelope.");
    if (entry.kind === "event") {
      historicalRerun = original.historical;
      eventServiceAccountId = original.event_service_account_id;
      const event = AppEventEnvelopeSchema.parse(original.input);
      if (
        !entry.event ||
        event.type !== entry.event.type ||
        event.version !== entry.event.version ||
        event.place?.type !== entry.event.place.type ||
        event.place.id !== entry.event.place.id ||
        (original.historical && manifest.ai)
      )
        throw new CodeDataError("BAD_INPUT", "The active version cannot replay this historical event.");
    }
  }
  if (entry.kind === "event") {
    const backlog = await codeSettings.get("core.code.event_backlog", { cacheMissDb: db });
    const [waiting] = await db<{ count: number }[]>`SELECT count(*)::int AS count FROM code.runs
      WHERE code_id=${code.id} AND trigger='event' AND state IN ('queued','running')`;
    if ((waiting?.count ?? 0) >= backlog)
      throw new CodeDataError("CONFLICT", "Event run backlog is full. Wait for runs to finish before replaying.");
  }
  let refused = false;
  try {
    await requireCodeVersionApproval(code, code.activeVersionId, db);
  } catch (error) {
    if (!input.tick || !(error instanceof CodeVersionError)) throw error;
    refused = true;
  }
  // A one-time occurrence waits for its predecessor instead of consuming its only tick as skipped.
  const busy = input.tick
    ? (
        await db`SELECT id FROM code.runs WHERE code_id=${code.id} AND schedule_key=${input.entrypoint}
        AND state IN ('queued','running') LIMIT 1`
      )[0]
    : undefined;
  if (input.tick && entry.at && busy) return null;
  const runId = await insertCodeRun(
    {
      codeId: code.id,
      versionId: code.activeVersionId,
      trigger: input.tick ? "schedule" : entry.kind === "event" ? "event" : "manual",
      entrypoint: input.entrypoint,
      input: CodeStartRequestSchema.shape.input.parse(input.input),
      eventServiceAccountId,
    },
    db,
  );
  if (entry.kind === "event" && entry.event)
    await db`UPDATE code.runs SET event_subject_key=${`${entry.event.place.type}:${entry.event.place.id}`},
      event_sequence=(SELECT sequence FROM code.run_outbox WHERE run_id=${runId}::uuid) WHERE id=${runId}::uuid`;
  if (historicalRerun)
    await db`INSERT INTO code.run_requests(code_id,request_key,run_id) VALUES(${code.id},${`historical:rerun:${runId}`},${runId}::uuid)`;
  if (entry.kind === "schedule")
    await db`UPDATE code.runs SET schedule_key=${input.entrypoint},scheduled_at=${scheduledAt} WHERE id=${runId}::uuid`;
  if (input.rerunOf && input.initiator)
    await db`UPDATE code.runs SET rerun_of=${input.rerunOf}::uuid,rerun_by=${input.initiator.userId}::uuid WHERE id=${runId}::uuid`;
  if (input.tick) {
    // Schedule identity deliberately excludes version: activating a new version cannot overlap the old tick.
    const scheduleKey = input.entrypoint;
    await db`UPDATE code.runs SET schedule_key=${scheduleKey},state=${busy ? "skipped" : "queued"},
      outcome=${busy ? "previous_schedule_running" : null},ended_at=CASE WHEN ${!!busy} THEN clock_timestamp() ELSE NULL END WHERE id=${runId}::uuid`;
    if (busy) {
      await persistCodeOutput(runId, db, 0);
      await db`DELETE FROM code.run_outbox WHERE run_id=${runId}::uuid`;
    }
  }
  if (refused) {
    await db`UPDATE code.runs SET state='failed',outcome='code_admission_refused',ended_at=clock_timestamp() WHERE id=${runId}::uuid`;
    if (!input.tick || !busy) await persistCodeOutput(runId, db, 0);
    await db`DELETE FROM code.run_outbox WHERE run_id=${runId}::uuid`;
  }
  await db`INSERT INTO code.run_requests(code_id,request_key,run_id,request_digest,tick_at)
    VALUES(${code.id},${input.requestKey},${runId}::uuid,${requestDigest},${input.tick?.slot ?? null})`;
  if (input.initiator)
    await audit.record(
      {
        action: "core.code.run.started",
        outcome: "allowed",
        actor: { userId: input.initiator.userId },
        target: { type: "code", id: code.id },
        requestId: input.initiator.requestId,
        metadata: { runId, versionId: code.activeVersionId, ...(input.rerunOf ? { rerunOf: input.rerunOf } : {}) },
      },
      db,
    );
  return { runId, duplicate: false };
}
/** Permission-aware manual start/rerun for CLI, chat and resource pages. Rerun uses a NEW request key. */
export async function startCodeRun(request: CodeStartRequest, context: CodeResourceContext): Promise<CodeStartResult> {
  const input = CodeStartRequestSchema.parse(request);
  const person = codePerson(context, true);
  await requireCodeEdit(input.codeId, context);
  const result = await sql.begin((db) =>
    enqueue({ ...input, requestKey: `manual:${input.idempotencyKey}`, initiator: { userId: person.id, requestId: context.requestId } }, db),
  );
  aiLive.wake();
  if (!result) throw new Error("Manual admission returned no run");
  return result;
}
/** Retained database tick receipts supplement Sync's at-least-once delivery and finite dedupe window. */
export const codeScheduleRequestKey = (entrypoint: string, slot: Date) =>
  `schedule:${new Bun.CryptoHasher("sha256").update(entrypoint).digest("hex")}:${slot.toISOString()}`;
export async function processCodeScheduleTick(tick: CodeScheduleTick): Promise<CodeStartResult | null> {
  return admitScheduleTick(tick);
}
/** Scheduler callbacks bind the current version atomically with admission, including concurrent activation. */
export async function processCurrentCodeScheduleTick(
  tick: Omit<CodeScheduleTick, "versionId"> & ({ cron: string; timeZone?: string } | { at: string; timeZone: string }),
): Promise<CodeStartResult | null> {
  return admitScheduleTick(tick);
}
async function admitScheduleTick(tick: ScheduledTick): Promise<CodeStartResult | null> {
  if (!Number.isFinite(tick.slot.getTime())) throw new RangeError("Invalid schedule slot");
  const result = await sql.begin(async (db) => {
    const [retained] = await db<
      { retained: boolean }[]
    >`SELECT ${tick.slot}>clock_timestamp()-${CODE_SCHEDULE_TICK_RETENTION_MS}*interval '1 millisecond'
      AND (${tick.at ?? null}::text IS NULL OR ${tick.slot}<=clock_timestamp()) AS retained`;
    if (!retained?.retained) return null;
    return enqueue(
      {
        codeId: tick.codeId,
        entrypoint: tick.entrypoint,
        input: null,
        tick,
        requestKey: codeScheduleRequestKey(tick.entrypoint, tick.slot),
      },
      db,
    );
  });
  aiLive.wake();
  return result;
}

type ClaimedRun = {
  payload_bytes: number;
  id: string;
  code_id: string;
  version_id: string;
  entrypoint: string;
  generation: number;
  deadline_at: Date;
  lease_expires_at: Date;
  input: RunnerLease["input"];
  event_service_account_id: string | null;
  trigger: string;
  scheduled_at: Date | null;
  bundle_hash: string;
  mandate_id: string;
  mandate_revision: number;
};
/** Fair DB admission, triggered by a Sync queue delivery. Tickets wake the fleet; they do not pin a worker to a busy Code.
 * Database rows and the generation fence guarantee one active lease despite repeated/delayed queue delivery.
 */
export async function claimCodeRuns(
  freeSlots: number,
  limits: CodeRunLimits,
  instanceId?: string,
  transaction?: SQL,
): Promise<ClaimedRun[]> {
  const slots = Math.min(freeSlots, await codeSettings.get("core.code.runner_slots"));
  if (!Number.isSafeInteger(slots) || slots < 1) throw new RangeError("Invalid runner capacity");
  const claim = async (db: SQL) => {
    await codeAdmissionLock(db);
    await db`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
    const claimed: ClaimedRun[] = [];
    // At most the configured slots are examined. Fairness is per Code, including Codes of the same owner.
    for (let index = 0; index < slots; index++) {
      const [candidate] = await db<{ id: string }[]>`
        SELECT c.id FROM code.codes c WHERE (c.state='active' OR (c.state='paused' AND c.pause_reason='manual'))
        AND EXISTS(SELECT 1 FROM code.runs r WHERE r.code_id=c.id AND r.state='queued'
          AND (c.state='active' OR r.trigger='path')
          AND r.version_id=c.active_version_id AND (r.deadline_at IS NULL OR r.deadline_at>clock_timestamp())
          AND (r.event_subject_key IS NULL OR NOT EXISTS(SELECT 1 FROM code.runs earlier WHERE earlier.code_id=r.code_id
            AND earlier.event_subject_key IS NOT NULL AND earlier.input->'place'=r.input->'place'
          AND earlier.state IN ('queued','running')
            AND (earlier.state='running' OR earlier.event_sequence<r.event_sequence))))
        AND (SELECT count(*) FROM code.runs r WHERE r.code_id=c.id AND r.state='running')<${limits.perCode}
        AND (SELECT count(*) FROM code.runs r JOIN code.codes o ON o.id=r.code_id WHERE r.state='running'
          AND ROW(o.owner_kind,o.owner_user_id,o.owner_type,o.owner_id,o.owner_app_id)
            IS NOT DISTINCT FROM ROW(c.owner_kind,c.owner_user_id,c.owner_type,c.owner_id,c.owner_app_id))<${limits.perOwner}
        ORDER BY c.last_dispatched_at NULLS FIRST,c.id LIMIT 1 FOR NO KEY UPDATE OF c SKIP LOCKED`;
      if (!candidate) break;
      const code = await findCode(candidate.id, db);
      if (!code?.activeVersionId) continue;
      try {
        await requireCodeVersionApproval(code, code.activeVersionId, db);
      } catch (error) {
        if (!(error instanceof CodeVersionError)) throw error;
        const stopped = await db<
          { id: string; generation: number }[]
        >`UPDATE code.runs SET state='failed',outcome='code_admission_refused',ended_at=clock_timestamp()
          WHERE id IN (SELECT id FROM code.runs WHERE code_id=${code.id} AND state='queued' ORDER BY created_at,id LIMIT 100) RETURNING id,generation`;
        for (const run of stopped) await persistCodeOutput(run.id, db, run.generation);
        await db`UPDATE code.codes SET last_dispatched_at=clock_timestamp() WHERE id=${code.id}`;
        continue;
      }
      const [mandate] = await db<{ id: string; revision: number }[]>`SELECT id,revision::int FROM auth.mandates
        WHERE owner_app_id IN ('core','runner') AND workload_type='code.version' AND workload_id=${code.activeVersionId}
        AND state='active' AND confirmed_at IS NOT NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())
        AND ((subject_kind='user' AND subject_user_id=${code.owner.kind === "person" ? code.owner.userId : null}::uuid)
          OR (subject_kind='service_account' AND subject_service_account_id=${code.serviceAccountId}::uuid))
        ORDER BY id LIMIT 1 FOR SHARE`;
      if (!mandate) {
        const stopped = await db<
          { id: string; generation: number }[]
        >`UPDATE code.runs SET state='failed',outcome='code_mandate_mismatch',ended_at=clock_timestamp()
          WHERE id IN (SELECT id FROM code.runs WHERE code_id=${code.id} AND state='queued' ORDER BY created_at,id LIMIT 100) RETURNING id,generation`;
        for (const run of stopped) await persistCodeOutput(run.id, db, run.generation);
        await db`UPDATE code.codes SET last_dispatched_at=clock_timestamp() WHERE id=${code.id}`;
        continue;
      }
      // Envelope places also match runs admitted before rollout with event-qualified ordering keys.
      const [run] = await db<ClaimedRun[]>`WITH next AS (
        SELECT r.id FROM code.runs r WHERE r.code_id=${code.id} AND r.version_id=${code.activeVersionId}::uuid AND r.state='queued'
        AND (${code.state}='active' OR r.trigger='path')
        AND (r.deadline_at IS NULL OR r.deadline_at>clock_timestamp())
        AND (r.event_subject_key IS NULL OR NOT EXISTS(SELECT 1 FROM code.runs earlier WHERE earlier.code_id=r.code_id
          AND earlier.event_subject_key IS NOT NULL AND earlier.input->'place'=r.input->'place'
          AND earlier.state IN ('queued','running')
          AND (earlier.state='running' OR earlier.event_sequence<r.event_sequence))) ORDER BY r.created_at,r.id LIMIT 1 FOR NO KEY UPDATE
      ), leased AS (
        UPDATE code.runs r SET state='running',generation=generation+1,runner_instance_id=${instanceId ?? null}::uuid,
          -- Pre-upgrade holds still offset their old daily balance, even after a retry.
          ai_reference_cost=0,
          started_at=COALESCE(started_at,clock_timestamp()),
          deadline_at=COALESCE(deadline_at,clock_timestamp()+${limits.wallMs}*interval '1 millisecond'),
          lease_expires_at=LEAST(COALESCE(deadline_at,clock_timestamp()+${limits.wallMs}*interval '1 millisecond'),
            clock_timestamp()+${CODE_RUN_LEASE_MS}*interval '1 millisecond')
        WHERE r.id=(SELECT id FROM next) RETURNING r.*
      ) SELECT leased.*,v.bundle_hash,${mandate.id}::text AS mandate_id,${mandate.revision}::int AS mandate_revision
        FROM leased JOIN code.versions v ON v.id=leased.version_id`;
      if (run) {
        await db`UPDATE code.codes SET last_dispatched_at=clock_timestamp() WHERE id=${code.id}`;
        claimed.push(run);
      }
    }
    return claimed;
  };
  if (transaction) return claim(transaction);
  const result = await sql.begin(claim);
  aiLive.wake();
  return result;
}
/** End a claimed attempt under its row lock before any delayed admission can arrive. */
async function stopClaimedRun(run: ClaimedRun, state: "failed" | "skipped", outcome: string) {
  await sql.begin(async (db) => {
    const ended = await db`UPDATE code.runs SET state=${state},outcome=${outcome},ended_at=clock_timestamp(),lease_expires_at=NULL
      WHERE id=${run.id}::uuid AND generation=${run.generation} AND state='running' RETURNING id`;
    if (ended.length) await persistCodeOutput(run.id, db, run.generation);
  });
}
/** Owner reads and signing happen after claim commit, outside dispatch locks. Missing owners never receive a token. */
export async function codeRunnerLease(
  run: ClaimedRun,
  sign: typeof signCodeRunToken = signCodeRunToken,
  options: { signal?: AbortSignal; ownerChecks?: Map<string, Promise<boolean>> } = {},
): Promise<RunnerLease | null> {
  const code = await findCode(run.code_id);
  const budget = AbortSignal.timeout(CODE_RUN_HEARTBEAT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, budget]) : budget;
  if (run.trigger === "path" && code && code.owner.kind !== "person" && !code.serviceAccountId) {
    await stopClaimedRun(run, "failed", "code_route_account_required");
    return null;
  }
  const ownerCheckKey = `${run.code_id}:${run.trigger === "path" ? "path" : "automation"}`;
  let check = code ? options.ownerChecks?.get(ownerCheckKey) : undefined;
  if (code && !check) {
    check = checkCodeOwnerBeforeRun(code, signal, run.trigger);
    options.ownerChecks?.set(ownerCheckKey, check);
  }
  if (!code || !(await check)) {
    const current = await findCode(run.code_id);
    await stopClaimedRun(
      run,
      current?.pauseReason === "owner_not_found" ? "skipped" : "failed",
      current?.pauseReason === "owner_not_found" ? "owner_not_found" : "code_not_active",
    );
    return null;
  }
  if (run.trigger === "event") {
    const refusal = await checkCodeEventBeforeRun(code, run, signal);
    if (refusal) {
      await stopClaimedRun(run, "failed", refusal);
      return null;
    }
  }
  signal.throwIfAborted();
  // Refresh the delivery lease after the bounded owner read. Never revive an expired or superseded generation.
  const [renewed] = await sql<{ lease_expires_at: Date }[]>`UPDATE code.runs
    SET lease_expires_at=LEAST(deadline_at,clock_timestamp()+${CODE_RUN_LEASE_MS}*interval '1 millisecond')
    WHERE id=${run.id}::uuid AND generation=${run.generation} AND state='running'
      AND lease_expires_at>clock_timestamp() AND deadline_at>clock_timestamp()
    RETURNING lease_expires_at`;
  if (!renewed) return null;
  const deadlineAt = run.deadline_at.getTime();
  const token = await sign(
    {
      codeId: run.code_id,
      versionId: run.version_id,
      runId: run.id,
      generation: run.generation,
      entrypoint: run.entrypoint,
      mandateId: run.mandate_id,
      mandateRevision: run.mandate_revision,
      bundleHash: run.bundle_hash,
    },
    { deadlineAt },
  );
  await openCodeOutput(
    {
      runId: run.id,
      codeId: run.code_id,
      generation: run.generation,
      deadlineAt,
      leaseExpiresAt: renewed.lease_expires_at.getTime(),
      token,
    },
    run.payload_bytes,
  );
  return {
    ...(run.trigger === "path" ? { kind: "request" as const } : {}),
    runId: run.id,
    codeId: run.code_id,
    versionId: run.version_id,
    entrypoint: run.entrypoint,
    generation: run.generation,
    mandateRevision: run.mandate_revision,
    bundleHash: run.bundle_hash,
    token,
    organizationId: "installation",
    trustTier: "code",
    deadlineAt,
    leaseExpiresAt: renewed.lease_expires_at.getTime(),
    heartbeatMs: CODE_RUN_HEARTBEAT_MS,
    outputBytes: run.payload_bytes,
    input:
      run.trigger === "event" && run.event_service_account_id
        ? withAppEventAccount(AppEventEnvelopeSchema.parse(run.input), run.event_service_account_id)
        : run.trigger === "path" || run.trigger === "event"
          ? run.input
          : { runId: run.id, scheduledAt: run.scheduled_at?.toISOString() ?? null, input: run.input },
  };
}
/** Heartbeats fence under the same row lock as the bridge and never refill a wall-clock budget. */
export async function heartbeatCodeRun(claims: CodeRunTokenClaims): Promise<{ leaseExpiresAt: number }> {
  const renewed = await sql.begin(async (db) => {
    await requireCodeRunFence(claims, db);
    const [row] = await db<{ lease_expires_at: Date }[]>`UPDATE code.runs
      SET lease_expires_at=LEAST(deadline_at,to_timestamp(${claims.exp}),clock_timestamp()+${CODE_RUN_LEASE_MS}*interval '1 millisecond')
      WHERE id=${claims.runId}::uuid RETURNING lease_expires_at`;
    if (!row) throw new Error("Lease disappeared while locked");
    await db`UPDATE code.runner_instances SET last_seen_at=clock_timestamp()
      WHERE instance_id=(SELECT runner_instance_id FROM code.runs WHERE id=${claims.runId}::uuid)`;
    return { leaseExpiresAt: row.lease_expires_at.getTime() };
  });
  await renewCodeOutput(claims, renewed.leaseExpiresAt);
  return renewed;
}
async function settleRun(runId: string, outcome: RunnerOutcome, limits: CodeRunLimits, db: SQL) {
  // An in-flight or uncertain Action is an effect boundary too. Never retry it automatically.
  const [result] = await db<{ retry: boolean; exhausted: boolean; generation: number }[]>`SELECT generation,
    (${outcome}<>'succeeded' AND generation<${limits.attempts} AND deadline_at>clock_timestamp()
      AND trigger<>'path' AND NOT effect_started AND NOT EXISTS(SELECT 1 FROM code.calls WHERE run_id=r.id AND kind='action')) AS retry,
    (${outcome}<>'succeeded' AND generation>=${limits.attempts} AND deadline_at>clock_timestamp()
      AND trigger<>'path' AND NOT effect_started AND NOT EXISTS(SELECT 1 FROM code.calls WHERE run_id=r.id AND kind='action')) AS exhausted
    FROM code.runs r WHERE id=${runId}::uuid`;
  const retry = result?.retry ?? false;
  await closeCodeOutput(runId, result?.generation, outcome);
  if (!retry) await persistCodeOutput(runId, db, result?.generation, outcome);
  await db`UPDATE code.calls SET state='uncertain',ended_at=clock_timestamp(),result='{"ok":false,"error":{"code":"code_result_unknown"}}'::json
    WHERE run_id=${runId}::uuid AND state='running'`;
  await db`UPDATE code.runs SET state=${retry ? "queued" : outcome === "succeeded" ? "succeeded" : "failed"},
    outcome=${retry ? null : result?.exhausted ? "retry_exhausted" : outcome}, ended_at=CASE WHEN ${retry} THEN NULL ELSE clock_timestamp() END,lease_expires_at=NULL WHERE id=${runId}::uuid`;
}
/** A reported failure before an Action can requeue within the ORIGINAL budgets; success is terminal. */
export async function completeCodeRun(claims: CodeRunTokenClaims, outcome: RunnerOutcome, response?: CodeRouteResponse): Promise<void> {
  const limits = await readCodeRunLimits();
  let streaming = false;
  let answered = false;
  await sql.begin(async (db) => {
    await requireCodeRunFence(claims, db);
    const [run] = await db<
      { trigger: string; streaming: boolean }[]
    >`SELECT trigger,output::jsonb ? 'file' AS streaming FROM code.runs WHERE id=${claims.runId}::uuid`;
    streaming = run?.streaming === true;
    if (run?.trigger === "path") {
      const parsed = CodeRouteResponseSchema.safeParse(response);
      if (outcome === "succeeded") {
        if (parsed.success && Buffer.byteLength(JSON.stringify(parsed.data)) <= CODE_REQUEST_LIMITS.responseBytes) {
          answered = true;
          if (!streaming) await db`UPDATE code.runs SET output=${JSON.stringify(parsed.data)}::text::json WHERE id=${claims.runId}::uuid`;
          if (parsed.data.status >= 500) outcome = "failed";
        } else outcome = "failed";
      }
    }
    await settleRun(claims.runId, outcome, limits, db);
    if (run?.trigger === "path" && outcome !== "succeeded" && !answered)
      await db`UPDATE code.runs SET input='null'::jsonb,output=NULL WHERE id=${claims.runId}::uuid`;
  });
  if (streaming) {
    try {
      await (await import("./file-channel")).settleCodeFile(claims.runId, outcome);
    } catch {
      // Completion is already durable; a missing broker or consumer cannot undo it.
      console.warn("code_file_settlement_unavailable", { runId: claims.runId });
    }
  }
  aiLive.wake();
}
/** Bounded crash recovery runs on every Core replica; SKIP LOCKED permits safe competing reconcilers. */
export async function reconcileCodeRuns(): Promise<void> {
  const limits = await readCodeRunLimits();
  const runnerPollMs = await codeSettings.get("core.code.runner_poll_ms");
  await sql.begin(async (db) => {
    await db`UPDATE code.runs SET input='null'::jsonb,output=NULL WHERE id IN(
      SELECT id FROM code.runs WHERE trigger='path' AND deadline_at<=clock_timestamp() AND (input<>'null'::jsonb OR output IS NOT NULL)
      ORDER BY deadline_at,id LIMIT 100 FOR UPDATE SKIP LOCKED)`;
    const expired = await db<{ id: string; timed_out: boolean }[]>`SELECT id,deadline_at<=clock_timestamp() AS timed_out FROM code.runs
      WHERE state='running' AND (lease_expires_at<=clock_timestamp() OR deadline_at<=clock_timestamp())
      ORDER BY lease_expires_at,id LIMIT 100 FOR UPDATE SKIP LOCKED`;
    for (const run of expired) await settleRun(run.id, run.timed_out ? "wall_clock_limit" : "lease_lost", limits, db);
    const stopped = await db<
      { id: string; generation: number }[]
    >`UPDATE code.runs r SET state='failed',outcome=CASE WHEN r.deadline_at<=clock_timestamp() THEN 'wall_clock_limit' ELSE 'code_not_active' END,ended_at=clock_timestamp()
      WHERE r.id IN(SELECT q.id FROM code.runs q JOIN code.codes c ON c.id=q.code_id WHERE q.state='queued'
        AND ((c.state<>'active' AND NOT(q.trigger='event' AND q.generation=0
            AND NOT(c.state='paused' AND c.pause_reason IS NOT DISTINCT FROM 'manual'))
          AND NOT(q.trigger='path' AND c.state='paused' AND c.pause_reason IS NOT DISTINCT FROM 'manual'))
          OR q.version_id IS DISTINCT FROM c.active_version_id OR q.deadline_at<=clock_timestamp())
        ORDER BY q.created_at,q.id LIMIT 100 FOR UPDATE OF q SKIP LOCKED) RETURNING r.id,r.generation`;
    for (const run of stopped) await persistCodeOutput(run.id, db, run.generation);
    // Periodic outbox repair covers queue retention, delivery exhaustion and a ticket consumed while all Codes were busy.
    await db`INSERT INTO code.run_outbox(run_id) SELECT id FROM code.runs WHERE state='queued'
      AND (wake_at IS NULL OR wake_at<clock_timestamp()-interval '30 seconds') ORDER BY wake_at NULLS FIRST,id LIMIT 100
      ON CONFLICT DO NOTHING`;
    await db`DELETE FROM code.run_requests WHERE (code_id,request_key) IN (
      SELECT code_id,request_key FROM code.run_requests WHERE tick_at<=clock_timestamp()-${CODE_SCHEDULE_TICK_RETENTION_MS}*interval '1 millisecond'
      ORDER BY tick_at LIMIT 1000 FOR UPDATE SKIP LOCKED)`;
    await db`DELETE FROM code.runner_instances WHERE instance_id IN(SELECT instance_id FROM code.runner_instances
      WHERE last_seen_at<clock_timestamp()-${runnerPollMs + CODE_RUN_LEASE_MS}*interval '1 millisecond' LIMIT 100)`;
  });
  aiLive.wake();
}
/** Signed free-slot telemetry is shared in Postgres. Reported slots are decremented in the fetch response path. */
export async function recordCodeRunner(instanceId: string, freeSlots: number): Promise<void> {
  const [known] = await sql`SELECT instance_id FROM code.runner_instances WHERE instance_id=${instanceId}::uuid`;
  if (!known) {
    // At most the recovery batch's 100 rows / 5 seconds can be introduced per second.
    const limit = Math.min(20, Math.max(1, Math.floor(await coreSettings.get<number>("security.rate_limit_per_second"))));
    if ((await ratelimit({ id: "code-runner-registration", limit }).check("fleet")).limited)
      throw new CodeDataError("CONFLICT", "Runner registration is busy. Retry the poll.");
  }
  await sql`INSERT INTO code.runner_instances(instance_id,free_slots) VALUES(${instanceId}::uuid,${freeSlots})
    ON CONFLICT(instance_id) DO UPDATE SET free_slots=EXCLUDED.free_slots,last_seen_at=clock_timestamp()`;
}
/** Administrative service: callers must carry Core admin authority; run payloads never enter this projection. */
export async function readCodeRunnerMetrics(
  context: CodeContext,
  page: { cursor?: string; limit?: number } = {},
): Promise<CodeRunnerMetrics> {
  if (!codePerson(context).roles.includes("admin")) throw new CodeDataError("FORBIDDEN", "Core admin required.");
  const limit = Math.min(Math.max(page.limit ?? 20, 1), 50);
  if (!Number.isSafeInteger(limit) || (page.cursor && !/^[a-f0-9-]{36}$/.test(page.cursor))) throw new RangeError("Invalid runner page");
  const [counts] = await sql<{ queued: number; running: number; oldest: number }[]>`SELECT
    count(*) FILTER(WHERE state='queued')::int AS queued,count(*) FILTER(WHERE state='running')::int AS running,
    COALESCE(EXTRACT(epoch FROM clock_timestamp()-MIN(created_at) FILTER(WHERE state='queued'))*1000,0)::float8 AS oldest
    FROM code.runs WHERE state IN ('queued','running')`;
  const freshnessMs = (await codeSettings.get("core.code.runner_poll_ms")) + CODE_RUN_LEASE_MS;
  // Places of the whole fleet: free slots plus the runs and authoring jobs fresh instances hold now.
  const [fleet] = await sql<
    { instances: number; free_slots: number; busy: number }[]
  >`WITH fresh AS (SELECT instance_id,free_slots FROM code.runner_instances
      WHERE last_seen_at>clock_timestamp()-${freshnessMs}*interval '1 millisecond')
    SELECT (SELECT count(*)::int FROM fresh) AS instances,(SELECT COALESCE(sum(free_slots),0)::int FROM fresh) AS free_slots,
      ((SELECT count(*) FROM code.runs WHERE state='running' AND runner_instance_id IN (SELECT instance_id FROM fresh))
        +(SELECT count(*) FROM code.jobs WHERE state='running' AND runner_instance_id IN (SELECT instance_id FROM fresh)))::int AS busy`;
  const runners = await sql<{ instance_id: string; free_slots: number; last_seen_at: Date }[]>`SELECT * FROM code.runner_instances
    WHERE last_seen_at>clock_timestamp()-${freshnessMs}*interval '1 millisecond'
    AND (${page.cursor ?? null}::uuid IS NULL OR instance_id>${page.cursor ?? null}::uuid) ORDER BY instance_id LIMIT ${limit + 1}`;
  const shown = runners.slice(0, limit);
  // One grouped count for the page: the places a runner holds are its running runs and authoring jobs.
  const ids = shown.map((r) => r.instance_id);
  const busy = shown.length
    ? await sql<{ instance_id: string; busy: number }[]>`SELECT instance_id,count(*)::int AS busy FROM (
        SELECT runner_instance_id AS instance_id FROM code.runs
          WHERE state='running' AND runner_instance_id=ANY(${sql.array(ids, "uuid")})
        UNION ALL SELECT runner_instance_id FROM code.jobs
          WHERE state='running' AND runner_instance_id=ANY(${sql.array(ids, "uuid")})) held GROUP BY instance_id`
    : [];
  const busyOf = new Map(busy.map((row) => [row.instance_id, row.busy]));
  return {
    queued: counts?.queued ?? 0,
    running: counts?.running ?? 0,
    oldestWaitingMs: Math.max(0, counts?.oldest ?? 0),
    instances: fleet?.instances ?? 0,
    freeSlots: fleet?.free_slots ?? 0,
    slots: (fleet?.free_slots ?? 0) + (fleet?.busy ?? 0),
    runners: shown.map((r) => ({
      instanceId: r.instance_id,
      freeSlots: r.free_slots,
      busySlots: busyOf.get(r.instance_id) ?? 0,
      lastSeenAt: r.last_seen_at.toISOString(),
    })),
    nextCursor: runners.length > limit ? runners[limit - 1]!.instance_id : null,
  };
}
