import { lazySync, sql } from "@k2b/cloud";
import type { signCodeRunToken } from "@k2b/cloud/code/run-token";
import { RunnerConfigSchema, type RunnerFetchRequest, type RunnerFetchResponse } from "@k2b/cloud/code/runner";
import { CAPABILITY_MAX_REQUEST_BYTES, CodeCheckedVersionManifestSchema } from "@k2b/cloud/contracts";
import { coreSettings, logger, startRuntimeInterval } from "@k2b/cloud/services";
import { createPgOutbox, type OutboxRow } from "@k2b/cloud/services/outbox";
import { ConflictError, type Queue, type ScheduleInfo, type Scheduler, type Worker } from "@k2b/sync";
import { claimCodeWork } from "./dispatch";
import { startCodeEventCatchupRuntime } from "./event-catchup";
import { startCodeEventConsumer } from "./events";
import { reconcileCodeJobs } from "./runner-jobs";
import {
  codeRunnerLease,
  codeScheduleRequestKey,
  processCurrentCodeScheduleTick,
  readCodeRunLimits,
  reconcileCodeRuns,
  recordCodeRunner,
} from "./scheduling";
import { CODE_SCHEDULE_TICK_RETENTION_MS } from "./scheduling-contracts";
import { codeSettings } from "./settings";

/** One installation-wide queue. A delivery is a dispatch wakeup, not an execution instruction or replay step. */
export type CodeRunWakeup = { runId: string };
export const codeRunQueue = lazySync((sync) => sync.queue<CodeRunWakeup>({ id: "core-code-runs" }));
export const codeRunScheduler = lazySync((sync) =>
  sync.scheduler({ id: "core-code-schedules", retention: { maxAgeMs: CODE_SCHEDULE_TICK_RETENTION_MS } }),
);
/** Postgres commit precedes publication; a crashed publisher can repeat delivery safely. */
export const createCodeRunOutbox = (queue: () => Queue<CodeRunWakeup>) =>
  createPgOutbox<OutboxRow & { run_id: string }>({
    table: "code.run_outbox",
    name: "core:code-runs",
    orderBy: "run_id",
    sequence: "sequence",
    batchSize: 100,
    reconcileIntervalMs: 1_000,
    publish: async (row) => {
      await queue().send({ data: { runId: row.run_id }, idempotencyKey: row.id });
      await sql`UPDATE code.runs SET wake_at=clock_timestamp() WHERE id=${row.run_id}::uuid`;
    },
  });
export const codeRunOutbox = createCodeRunOutbox(codeRunQueue);
/** Job tickets use the same queue/consumer and therefore the same runner slot advertisement. */
export const createCodeJobOutbox = (queue: () => Queue<CodeRunWakeup>) =>
  createPgOutbox<OutboxRow & { job_id: string }>({
    table: "code.job_outbox",
    name: "core:code-jobs",
    orderBy: "job_id",
    sequence: "sequence",
    batchSize: 100,
    reconcileIntervalMs: 1000,
    publish: async (row) => {
      await queue().send({ data: { runId: row.job_id }, idempotencyKey: row.id });
    },
  });
export const codeJobOutbox = createCodeJobOutbox(codeRunQueue);
/** Configuration is read at runner startup. No runner environment variables control budgets. */
export async function readCodeRunnerConfig() {
  return RunnerConfigSchema.parse({
    slots: await codeSettings.get("core.code.runner_slots"),
    pollMs: await codeSettings.get("core.code.runner_poll_ms"),
    retryMs: await codeSettings.get("core.code.runner_retry_ms"),
    transportMs: await codeSettings.get("core.code.runner_transport_ms"),
    bundleBytes: await codeSettings.get("core.code.bundle_bytes"),
    cacheBytes: await codeSettings.get("core.code.runner_cache_bytes"),
    bridgeBytes: CAPABILITY_MAX_REQUEST_BYTES,
    bridgeConcurrency: await codeSettings.get("core.code.runner_bridge_concurrency"),
    processMemoryBytes: await codeSettings.get("core.code.runner_process_memory_bytes"),
  });
}
/** Same stateless fetch implementation is used by HTTP and in-process multi-runner integration tests. */
export async function fetchCodeRuns(
  request: RunnerFetchRequest,
  signal: AbortSignal,
  dependencies: { queue?: Queue<CodeRunWakeup>; sign?: typeof signCodeRunToken } = {},
): Promise<RunnerFetchResponse> {
  const config = await readCodeRunnerConfig();
  const free = Math.min(request.freeSlots, config.slots);
  await recordCodeRunner(request.instanceId, free);
  const pollDeadline = performance.now() + config.pollMs;
  // Let each broker pull finish naturally. Aborting an expired poll can discard a
  // delivery already buffered during event-loop contention until its ack wait ends.
  const reader = await (dependencies.queue ?? codeRunQueue()).reader({ signal });
  try {
    while (!signal.aborted) {
      const waitMs = Math.min(1000, pollDeadline - performance.now());
      if (waitMs <= 0) break;
      const ticket = await reader.receive({ waitMs, signal });
      if (!ticket) continue;
      // Selection skips Codes at their limit rather than making this runner wait behind their tickets.
      const { runs, jobs } = await claimCodeWork(free, request.instanceId, await readCodeRunLimits());
      await ticket.ack();
      if (runs.length || jobs.length) {
        const ownerChecks = new Map<string, Promise<boolean>>();
        // Parallel bounded reads share one owner check per Code and cannot discard another Code's lease.
        const prepared = await Promise.all(
          runs.map(async (run) => {
            try {
              // The poll budget bounds queue waiting. Claimed work keeps its existing owner-read budget and caller cancellation.
              return await codeRunnerLease(run, dependencies.sign, { signal, ownerChecks });
            } catch {
              logger("core:code-scheduling").warn("code_run_lease_unavailable", { runId: run.id });
              return null; // Unsent claims recover through expiry; their original attempt/deadline budgets still apply.
            }
          }),
        );
        const leases = prepared.filter((lease) => lease !== null);
        try {
          await recordCodeRunner(request.instanceId, free - leases.length - jobs.length);
        } catch {
          logger("core:code-scheduling").warn("code_runner_metrics_unavailable");
        }
        if (leases.length || jobs.length) return { runs: leases, jobs };
      }
    }
    return { runs: [] };
  } finally {
    await reader.close();
  }
}

export const codeScheduleId = (codeId: string, entrypoint: string) =>
  `code:${new Bun.CryptoHasher("sha256").update(`${codeId}:${entrypoint}`).digest("hex")}`;
/** Every replica registers all handlers, in bounded database pages. Definition changes and deletion
 * recheck the current Code under its row lock, so another replica's newer snapshot cannot be undone.
 * Stable entrypoint IDs keep retained ticks across version activation; callbacks bind the current version.
 */
export function createCodeScheduleReconciler(scheduler: Scheduler) {
  const pendingDeletes = new Map<string, ScheduleInfo>();
  const remove = async (schedule: ScheduleInfo) => {
    pendingDeletes.set(schedule.id, schedule);
    try {
      await scheduler.delete({ id: schedule.id });
    } catch (error) {
      // Another replica replaced the definition; let fresh inventory and Code authority decide its fate.
      if (error instanceof ConflictError) pendingDeletes.delete(schedule.id);
      throw new Error(`Could not delete schedule ${schedule.id}: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
    pendingDeletes.delete(schedule.id);
  };
  return async () => {
    // Failed cleanup can outlive its definition. Retain its identity for the
    // next pass, which rechecks current Code authority before retrying.
    const registered = [...new Map([...pendingDeletes, ...(await scheduler.list()).map((item) => [item.id, item] as const)]).values()];
    const defaultTimeZone = await coreSettings.get<string>("app.timezone");
    let cursor = "";
    while (true) {
      const codes = await sql<{ id: string }[]>`SELECT id FROM code.codes WHERE id>${cursor} ORDER BY id LIMIT 50`;
      for (const code of codes) {
        try {
          const due: Array<{ codeId: string; entrypoint: string; at: string; timeZone: string; slot: Date }> = [];
          await sql.begin(async (db) => {
            await db`SELECT id FROM code.codes WHERE id=${code.id} FOR UPDATE`;
            const [current] = await db<{ state: string; manifest: unknown }[]>`SELECT c.state,v.manifest FROM code.codes c
            LEFT JOIN code.versions v ON v.id=c.active_version_id WHERE c.id=${code.id}`;
            const manifest = CodeCheckedVersionManifestSchema.safeParse(current?.manifest);
            const desired = new Set<string>();
            if (current?.state === "active" && manifest.success)
              for (const entry of manifest.data.entrypoints) {
                if (entry.kind !== "schedule") continue;
                if (entry.at) {
                  const slot = new Date(entry.at);
                  const [ready] = await db<{ due: boolean }[]>`SELECT ${slot}<=clock_timestamp()
                    AND ${slot}>clock_timestamp()-${CODE_SCHEDULE_TICK_RETENTION_MS}*interval '1 millisecond'
                    AND NOT EXISTS(SELECT 1 FROM code.run_requests WHERE code_id=${code.id}
                      AND request_key=${codeScheduleRequestKey(entry.entrypoint, slot)}) AS due`;
                  if (ready?.due)
                    due.push({
                      codeId: code.id,
                      entrypoint: entry.entrypoint,
                      at: entry.at,
                      timeZone: entry.timeZone ?? defaultTimeZone,
                      slot,
                    });
                  continue;
                }
                if (!entry.cron) continue;
                const cron = entry.cron;
                const id = codeScheduleId(code.id, entry.entrypoint);
                desired.add(id);
                try {
                  const pending = pendingDeletes.get(id);
                  if (pending) await remove(pending);
                  await scheduler.create({
                    id,
                    cron,
                    timezone: entry.timeZone ?? defaultTimeZone,
                    misfire: "latest",
                    meta: { family: "code", codeId: code.id },
                    process: async (ctx) => {
                      await processCurrentCodeScheduleTick({
                        codeId: code.id,
                        entrypoint: entry.entrypoint,
                        cron,
                        timeZone: entry.timeZone ?? defaultTimeZone,
                        slot: ctx.slot,
                      });
                    },
                  });
                } catch (error) {
                  logger("core:code-scheduling").error("code_schedule_sync_failed", {
                    codeId: code.id,
                    scheduleId: id,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
              }
            for (const schedule of registered) {
              if (schedule.id.startsWith("code:") && schedule.meta?.codeId === code.id && !desired.has(schedule.id))
                try {
                  await remove(schedule);
                } catch (error) {
                  logger("core:code-scheduling").error("code_schedule_delete_failed", {
                    codeId: code.id,
                    scheduleId: schedule.id,
                    error: error instanceof Error ? error.message : String(error),
                  });
                }
            }
          });
          // Admission reacquires the row and verifies the exact current timing after this snapshot's transaction.
          for (const tick of due) await processCurrentCodeScheduleTick(tick);
        } catch (error) {
          logger("core:code-scheduling").error("code_schedule_sync_failed", {
            codeId: code.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (codes.length < 50) break;
      cursor = codes.at(-1)!.id;
    }
    // Deleted Codes cannot acquire new active versions. Check absence freshly, never against a replica-local desired set.
    for (const schedule of registered) {
      if (!schedule.id.startsWith("code:") || typeof schedule.meta?.codeId !== "string") continue;
      const [exists] = await sql`SELECT id FROM code.codes WHERE id=${schedule.meta.codeId}`;
      if (!exists)
        try {
          await remove(schedule);
        } catch (error) {
          logger("core:code-scheduling").error("code_schedule_delete_failed", {
            scheduleId: schedule.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
    }
  };
}

/** Core lifecycle owns the queue publisher, scheduler worker and bounded lease/outbox repair. Stop drains every owned task. */
export async function startCodeScheduling(): Promise<() => Promise<void>> {
  const stopEventConsumer = startCodeEventConsumer();
  let worker: Worker | undefined;
  let stopCatchup: (() => Promise<void>) | undefined;
  const reconcileSchedules = createCodeScheduleReconciler(codeRunScheduler());
  const recover = async () => {
    await reconcileCodeRuns();
    await reconcileCodeJobs();
    await reconcileSchedules();
    await codeRunOutbox.notify();
    await codeJobOutbox.notify();
  };
  try {
    worker = await codeRunScheduler().process();
    stopCatchup = await startCodeEventCatchupRuntime();
    codeRunOutbox.start();
    codeJobOutbox.start();
  } catch (error) {
    stopEventConsumer();
    await stopCatchup?.();
    worker?.stop();
    await worker?.drain();
    await codeRunOutbox.stop();
    await codeJobOutbox.stop();
    throw error;
  }
  const recovery = startRuntimeInterval({
    intervalMs: 5_000,
    run: recover,
    onError: (error) => {
      logger("core:code-scheduling").error("code_scheduling_recovery_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });
  return async () => {
    await recovery.stop();
    stopEventConsumer();
    await stopCatchup?.();
    worker?.stop();
    await worker?.drain();
    await codeRunOutbox.stop();
    await codeJobOutbox.stop();
  };
}
