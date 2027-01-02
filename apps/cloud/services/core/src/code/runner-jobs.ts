import { sql } from "@k2b/cloud";
import { authorizeCodeExecution } from "@k2b/cloud/ai";
import {
  CODE_CHECK_LIMITS,
  type CodeCheckHost,
  type CodeCheckRequest,
  type CodeCheckResult,
  CodeCheckResultSchema,
  type CodeTestExecution,
  type CodeTestLimits,
  type CodeTestResult,
  CodeTestResultSchema,
  checkCodePage,
} from "@k2b/cloud/code";
import { notifyChatRun } from "@k2b/cloud/code/chat-run-wake";
import {
  type RunnerJobLease,
  type RunnerJobProof,
  type RunnerJobResult,
  RunnerJobResultSchema,
  RunnerLeaseLostError,
} from "@k2b/cloud/code/runner";
import type { SQL } from "bun";
import { type CodeContext, codePerson } from "./access";
import { codeAdmissionLock } from "./admission";
import { CodeJobError } from "./job-errors";
import { CODE_RUN_HEARTBEAT_MS, CODE_RUN_LEASE_MS } from "./scheduling-contracts";
import { codeSettings } from "./settings";
import { findCode } from "./store";
import type { CodeTestingHost } from "./testing";
import { CodeVersionError, requireCodeVersionApproval } from "./version-approval";

type SavedVersion = { codeId: string; versionId: string };

/** Only trusted Core code constructs these inputs: SDK/grants and all limits must come from Core, never author JSON. */
export type CodeRunnerJobInput =
  | { kind: "check"; request: CodeCheckRequest }
  | { kind: "test" | "simulate"; execution: CodeTestExecution; limits: CodeTestLimits };
const digest = (key: string) => new Bun.CryptoHasher("sha256").update(key).digest("hex");
export async function claimCodeJob(instanceId: string, db: SQL): Promise<RunnerJobLease | undefined> {
  const key = crypto.getRandomValues(new Uint8Array(32)).toHex();
  const [row] = await db<
    {
      id: string;
      kind: RunnerJobLease["kind"];
      generation: number;
      deadline_at: Date;
      lease_expires_at: Date;
      input_bytes: number;
      output_bytes: number;
    }[]
  >`WITH next AS(
    SELECT id FROM code.jobs WHERE state='queued' AND deadline_at>clock_timestamp() ORDER BY created_at,id LIMIT 1 FOR NO KEY UPDATE SKIP LOCKED)
    UPDATE code.jobs SET state='running',generation=generation+1,lease_key_hash=${digest(key)},runner_instance_id=${instanceId}::uuid,
    lease_expires_at=LEAST(deadline_at,clock_timestamp()+${CODE_RUN_LEASE_MS}*interval '1 millisecond') WHERE id=(SELECT id FROM next) RETURNING *`;
  return row
    ? {
        jobId: row.id,
        kind: row.kind,
        generation: row.generation,
        leaseKey: key,
        deadlineAt: row.deadline_at.getTime(),
        leaseExpiresAt: row.lease_expires_at.getTime(),
        heartbeatMs: CODE_RUN_HEARTBEAT_MS,
        inputBytes: row.input_bytes,
        outputBytes: row.output_bytes,
      }
    : undefined;
}
export async function fenceCodeJob(proof: RunnerJobProof, db: SQL, lock = true) {
  const [row] = await db<
    {
      kind: RunnerJobLease["kind"];
      input: string;
      input_bytes: number;
      output_bytes: number;
      deadline_at: Date;
      owner_id: string;
      conversation_id: string;
      turn_id: string;
      calls_limit: number;
      call_bytes: number;
    }[]
  >`SELECT * FROM code.jobs
    WHERE id=${proof.jobId}::uuid AND generation=${proof.generation} AND lease_key_hash=${digest(proof.leaseKey)}
      AND state='running' AND lease_expires_at>clock_timestamp() AND deadline_at>clock_timestamp() ${lock ? db`FOR UPDATE` : db``}`;
  if (!row) throw new RunnerLeaseLostError();
  return row;
}
export async function readCodeJobInput(proof: RunnerJobProof) {
  return sql.begin(async (db) => {
    const row = await fenceCodeJob(proof, db);
    return row.input;
  });
}
export async function heartbeatCodeJob(proof: RunnerJobProof) {
  const job = await fenceCodeJob(proof, sql, false);
  let authorized = true;
  if (job.kind === "chat") {
    try {
      await authorizeCodeExecution(job.conversation_id, job.turn_id, { storedPersonId: job.owner_id });
    } catch {
      authorized = false;
    }
  }
  const heartbeat = await sql.begin(async (db) => {
    await fenceCodeJob(proof, db);
    if (!authorized) {
      await db`UPDATE code.jobs SET state='cancelled',input=NULL,lease_key_hash=NULL,lease_expires_at=NULL WHERE id=${proof.jobId}::uuid`;
      return null;
    }
    const [row] = await db<
      { lease_expires_at: Date }[]
    >`UPDATE code.jobs SET lease_expires_at=LEAST(deadline_at,clock_timestamp()+${CODE_RUN_LEASE_MS}*interval '1 millisecond') WHERE id=${proof.jobId}::uuid RETURNING lease_expires_at`;
    await db`UPDATE code.runner_instances SET last_seen_at=clock_timestamp() WHERE instance_id=(SELECT runner_instance_id FROM code.jobs WHERE id=${proof.jobId}::uuid)`;
    return { leaseExpiresAt: row!.lease_expires_at.getTime() };
  });
  if (!heartbeat) {
    notifyChatRun(proof.jobId, "status");
    throw new RunnerLeaseLostError();
  }
  return heartbeat;
}
export async function completeCodeJob(proof: RunnerJobProof, result: RunnerJobResult) {
  const kind = await sql.begin(async (db) => {
    const row = await fenceCodeJob(proof, db);
    const validation = RunnerJobResultSchema.safeParse(result);
    let parsed: RunnerJobResult = validation.success ? validation.data : { kind: "error", code: "code_job_failed" };
    if (Buffer.byteLength(JSON.stringify(parsed)) > row.output_bytes) parsed = { kind: "error", code: "code_job_output_limit" };
    if (
      parsed.kind !== "error" &&
      (parsed.kind !== row.kind || ((parsed.kind === "test" || parsed.kind === "simulate") && parsed.result.mode !== row.kind))
    )
      parsed = { kind: "error", code: "code_job_failed" };
    await db`UPDATE code.jobs SET state=${parsed.kind === "error" ? "failed" : "succeeded"},result=${JSON.stringify(parsed)}::text::jsonb,input=NULL,lease_expires_at=NULL,lease_key_hash=NULL WHERE id=${proof.jobId}::uuid`;
    return row.kind;
  });
  if (kind === "chat") notifyChatRun(proof.jobId, "status");
}
/** Crash recovery never replays production effects: authoring roles have only a fake bridge. */
export async function reconcileCodeJobs() {
  const attempts = await codeSettings.get("core.code.automatic_attempts");
  await sql`UPDATE code.jobs SET state=CASE WHEN deadline_at<=clock_timestamp() OR generation>=${attempts} THEN 'failed' ELSE 'queued' END,
    result=CASE WHEN deadline_at<=clock_timestamp() THEN '{"kind":"error","code":"code_job_time_limit"}'::jsonb WHEN generation>=${attempts} THEN '{"kind":"error","code":"code_job_failed"}'::jsonb ELSE NULL END,
    lease_expires_at=NULL,lease_key_hash=NULL
    WHERE kind<>'chat' AND id IN(SELECT id FROM code.jobs WHERE (state='running' AND lease_expires_at<=clock_timestamp()) OR (state='queued' AND deadline_at<=clock_timestamp()) ORDER BY deadline_at,id LIMIT 100 FOR UPDATE SKIP LOCKED)`;
  // Chat jobs can have real effects. Expiry is terminal, never a retry of an uncertain execution.
  const expired = await sql<
    { id: string }[]
  >`UPDATE code.jobs SET state='failed',result='{"kind":"error","code":"code_job_time_limit"}'::jsonb,
    input=NULL,lease_expires_at=NULL,lease_key_hash=NULL
    WHERE id IN(SELECT id FROM code.jobs WHERE kind='chat' AND ((state='running' AND lease_expires_at<=clock_timestamp()) OR (state='queued' AND deadline_at<=clock_timestamp())) ORDER BY deadline_at,id LIMIT 100 FOR UPDATE SKIP LOCKED) RETURNING id`;
  for (const job of expired) notifyChatRun(job.id, "status");
  await sql`INSERT INTO code.job_outbox(job_id) SELECT id FROM code.jobs WHERE state='queued' ORDER BY created_at,id LIMIT 100 ON CONFLICT DO NOTHING`;
  await sql`DELETE FROM code.jobs WHERE id IN(SELECT id FROM code.jobs WHERE deadline_at<clock_timestamp()-interval '15 seconds' ORDER BY deadline_at LIMIT 100 FOR UPDATE SKIP LOCKED)`;
}
/** Bounded shared database wait, safe through any Core instance; cancellation fences current runner work. */
async function submitJob(input: CodeRunnerJobInput, context: CodeContext, version?: SavedVersion): Promise<RunnerJobResult> {
  const person = codePerson(context, true);
  context.signal?.throwIfAborted();
  const encoded = JSON.stringify(input);
  if (Buffer.byteLength(encoded) > CODE_CHECK_LIMITS.requestBytes) throw new CodeJobError("code_job_request_limit");
  const queueMax = await codeSettings.get("core.code.job_pending");
  const ownerMax = await codeSettings.get("core.code.concurrency_per_owner");
  const waitMs = await codeSettings.get("core.code.job_wait_ms");
  const workMs = input.kind === "check" ? (input.request.limits?.checkMs ?? CODE_CHECK_LIMITS.checkMs) : input.limits.wallClockMs;
  const [job] = await sql.begin(async (db) => {
    await codeAdmissionLock(db);
    if (version) {
      await db`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
      await db`SELECT id FROM code.codes WHERE id=${version.codeId} FOR SHARE`;
      const code = await findCode(version.codeId, db);
      if (!code || code.activeVersionId !== version.versionId)
        throw new CodeVersionError("code_version_unavailable", "Preview requires the active Code version.");
      await requireCodeVersionApproval(code, version.versionId, db);
    }
    const [counts] = await db<
      { total: number; own: number }[]
    >`SELECT count(*)::int AS total,count(*) FILTER(WHERE owner_id=${person.id}::uuid)::int AS own FROM code.jobs WHERE state IN('queued','running')`;
    if (counts!.total >= queueMax || counts!.own >= ownerMax) throw new CodeJobError("code_job_busy");
    return db<
      { id: string; deadline_at: Date }[]
    >`INSERT INTO code.jobs(kind,owner_id,input,input_bytes,output_bytes,deadline_at,version_id)
      VALUES(${input.kind},${person.id}::uuid,${encoded},${Buffer.byteLength(encoded)},${CODE_CHECK_LIMITS.outputBytes},clock_timestamp()+${waitMs + workMs}*interval '1 millisecond',${version?.versionId ?? null}::uuid) RETURNING id,deadline_at`;
  });
  if (!job) throw new CodeJobError("code_job_failed");
  const timeout = AbortSignal.timeout(waitMs + workMs);
  const signal = AbortSignal.any([timeout, ...(context.signal ? [context.signal] : [])]);
  try {
    while (!signal.aborted) {
      const [row] = await sql<{ state: string; result: unknown }[]>`SELECT state,result FROM code.jobs WHERE id=${job.id}::uuid`;
      if (row?.result) {
        const result = RunnerJobResultSchema.parse(row.result);
        if (result.kind === "error") throw new CodeJobError(result.code);
        return result;
      }
      if (!row || row.state === "cancelled") throw new CodeJobError("code_job_cancelled");
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, 100);
        signal.addEventListener("abort", done, { once: true });
        if (signal.aborted) done();
      });
    }
    throw new CodeJobError(context.signal?.aborted ? "code_job_cancelled" : "code_job_time_limit");
  } finally {
    await sql`UPDATE code.jobs SET state='cancelled',input=NULL,lease_key_hash=NULL WHERE id=${job.id}::uuid AND state IN('queued','running')`;
  }
}
/** Core-owned authoring budgets sent unchanged to the runner checker role.
 * Compiler RSS keeps CODE_CHECK_LIMITS.memoryBytes; the workerd process budget applies only to execution. */
export async function readCodeCheckLimits() {
  return {
    ...CODE_CHECK_LIMITS,
    sourceBytes: Math.min(CODE_CHECK_LIMITS.sourceBytes, await codeSettings.get("core.code.source_bytes")),
    bundleBytes: Math.min(CODE_CHECK_LIMITS.bundleBytes, await codeSettings.get("core.code.bundle_bytes")),
    files: Math.min(CODE_CHECK_LIMITS.files, await codeSettings.get("core.code.source_files")),
    checkMs: Math.min(CODE_CHECK_LIMITS.checkMs, await codeSettings.get("core.code.wall_clock_ms")),
  };
}
/** Production remote checker for C8/C18a/C19. The caller supplies platform-generated SDK/grant metadata. */
export function createRunnerCodeCheckHost(context: CodeContext, version?: SavedVersion): Extract<CodeCheckHost, { check: unknown }> {
  return {
    check: async (request: CodeCheckRequest, signal?: AbortSignal): Promise<CodeCheckResult> => {
      const effective = {
        ...context,
        signal: signal ? AbortSignal.any([signal, ...(context.signal ? [context.signal] : [])]) : context.signal,
      };
      const limits = await readCodeCheckLimits();
      const result = await submitJob({ kind: "check", request: { ...request, limits } }, effective, version);
      if (result.kind !== "check") throw new CodeJobError("code_job_failed");
      return CodeCheckResultSchema.parse(result.result);
    },
  };
}
/** Production fake-only test host. Every check and execution uses the shared runner pool, never Core's process. */
export async function createRunnerCodeTestingHost(context: CodeContext, version?: SavedVersion): Promise<CodeTestingHost> {
  const limits: CodeTestLimits = {
    requestBytes: CODE_CHECK_LIMITS.requestBytes,
    outputBytes: CODE_CHECK_LIMITS.outputBytes,
    cases: await codeSettings.get("core.code.test_cases"),
    runs: await codeSettings.get("core.code.test_runs"),
    calls: await codeSettings.get("core.code.calls_per_run"),
    wallClockMs: await codeSettings.get("core.code.wall_clock_ms"),
  };
  return {
    ...createRunnerCodeCheckHost(context, version),
    limits,
    execute: async (execution, signal) => {
      const result = await submitJob(
        { kind: execution.mode, execution, limits },
        { ...context, signal: signal ? AbortSignal.any([signal, ...(context.signal ? [context.signal] : [])]) : context.signal },
        version,
      );
      if (result.kind !== "test" && result.kind !== "simulate") throw new CodeJobError("code_job_failed");
      return gateCodeTestPages(CodeTestResultSchema.parse(result.result), checkCodePage, signal);
    },
  };
}

/**
 * Cloud's quality gate on every page a test run answered with, one page at a time: the author reads its findings
 * beside the run before submitting the version.
 */
export async function gateCodeTestPages(
  result: CodeTestResult,
  check: typeof checkCodePage = checkCodePage,
  signal?: AbortSignal,
): Promise<CodeTestResult> {
  const cases = [];
  for (const item of result.cases) {
    const runs = [];
    for (const run of item.runs) {
      const value = run.value;
      const page =
        value && typeof value === "object" && !Array.isArray(value) && value.kind === "html" && typeof value.body === "string"
          ? { findings: await check(value.body, signal) }
          : undefined;
      runs.push(page ? { ...run, page } : run);
    }
    cases.push({ ...item, runs });
  }
  return { ...result, cases };
}
