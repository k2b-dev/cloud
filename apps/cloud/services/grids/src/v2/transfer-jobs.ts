import { open } from "node:fs/promises";
import { lazySync, sql } from "@k2b/cloud";
import { hasPermission } from "@k2b/cloud/server";
import { backgroundWork, logger, startRuntimeInterval, stopRuntimeResources } from "@k2b/cloud/services";
import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import type { Worker as SyncWorker } from "@k2b/sync";
import { GridsBase, verify } from "../engine/base";
import { unwrap } from "../engine/rsql-store";
import { GridsDbError } from "../engine/store";
import { fileObjects } from "./file-objects";
import { withFileSnapshot } from "./file-snapshot";
import { GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";
import { TRANSFER_CHUNK_BYTES, TRANSFER_MAX_RECOVERIES, type TransferCheck, transferErrorCode } from "./transfer-contracts";
import { REBUILD_MS, rebuildTransferFile, TransferRebuildError } from "./transfer-rebuild";
import { stopTransferSweep, sweepTransferFiles, withTransferFiles } from "./transfer-scratch";
import { expireTransfers, loadTransfer, publishImportedBase, type TransferRow, transferReadPermission } from "./transfers";

const log = logger("grids:v2-transfers");
/** Overall install: create, stream import, configure, protected search rebuild/completion and reopen/verify. */
export const IMPORT_INSTALL_MS = GRIDS_RSQL_BUDGETS.exportMs + 3 * GRIDS_RSQL_BUDGETS.statementMs;
export const TRANSFER_CLAIM_MS = Math.max(REBUILD_MS, IMPORT_INSTALL_MS) + GRIDS_RSQL_BUDGETS.statementMs;
const CLAIM_MS = TRANSFER_CLAIM_MS;
const delivery = { ackWaitMs: CLAIM_MS, maxAttempts: 3, maxInFlight: 1, backoffMs: [1000, 5000] };
const transferJob = lazySync((sync) => sync.job<{ id: string; attempt: number }>({ id: "grids:v2-transfer", delivery }));
type Context = { signal: AbortSignal; heartbeat(): Promise<void>; resubmit?(options: { delayMs: number }): void };
class Stopped extends Error {}

/** A stable job key is only a wakeup; the database is the intent and result, including after queue retention. */
export async function submitTransfer(id?: string, background = false): Promise<void> {
  // One durable dispatch slot globally prevents a single owner from filling NATS ahead of the others.
  const row = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('grids:v2-transfer-dispatch',0))`;
    const active = await tx`SELECT id FROM grids.transfers WHERE expires_at>now() AND
      (status='running' AND updated_at>now()-${CLAIM_MS}*interval '1 millisecond'
        OR status='queued' AND dispatched_at>now()-${CLAIM_MS}*interval '1 millisecond') LIMIT 1`;
    if (active.length) return undefined;
    const [next] = await tx<TransferRow[]>`SELECT t.* FROM grids.transfers t
      JOIN grids.transfer_owners o ON o.owner=t.owner
      WHERE t.status='queued' AND t.expires_at>now()
      ORDER BY o.last_served_at,t.created_at,t.id LIMIT 1 FOR UPDATE OF t`;
    if (!next) return undefined;
    await tx`UPDATE grids.transfers SET dispatched_at=now() WHERE id=${next.id}::uuid`;
    await tx`UPDATE grids.transfer_owners SET last_served_at=now() WHERE owner=${next.owner}`;
    return next;
  });
  if (!row) return;
  try {
    await transferJob().submit({
      key: `${row.id}:${row.attempt}:${row.recoveries}`,
      input: { id: row.id, attempt: row.attempt },
      coalesce: true,
    });
  } catch (error) {
    await sql`UPDATE grids.transfers SET
      status=CASE WHEN ${!background && row.id === id} OR queue_failed_at<now()-${CLAIM_MS}*interval '1 millisecond' THEN 'failed' ELSE 'queued' END,
      error='queue_unavailable',queue_failed_at=coalesce(queue_failed_at,now()),dispatched_at=NULL,updated_at=now()
      WHERE id=${row.id}::uuid AND status='queued' AND attempt=${row.attempt}`;
    log.warn("Transfer could not be queued; recovery retries", {
      id: row.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Claims are fenced in Postgres, so a late worker cannot publish after retry, cancellation or another claim. */
export async function runTransfer(id: string, attempt: number, context: Context, leaseMs = CLAIM_MS): Promise<void> {
  context.signal.throwIfAborted();
  await sql`UPDATE grids.transfers SET status='failed',error='stalled',run_token=NULL,updated_at=now()
    WHERE id=${id}::uuid AND attempt=${attempt} AND status='running' AND recoveries+1>=${TRANSFER_MAX_RECOVERIES}
      AND updated_at<now()-${leaseMs}*interval '1 millisecond'`;
  const token = crypto.randomUUID();
  const [row] = await sql<TransferRow[]>`UPDATE grids.transfers SET recoveries=recoveries+CASE WHEN status='running' THEN 1 ELSE 0 END,
    status='running',run_token=${token}::uuid,updated_at=now(),error=NULL,queue_failed_at=NULL
    WHERE id=${id}::uuid AND attempt=${attempt} AND expires_at>now() AND
      (status='queued' OR (status='running' AND updated_at < now() - ${leaseMs} * interval '1 millisecond')) RETURNING *`;
  if (!row) {
    const pending = await loadTransfer(id);
    if (pending?.status === "running" && pending.attempt === attempt) context.resubmit?.({ delayMs: CLAIM_MS });
    return;
  }
  const stopped = new AbortController();
  const signal = AbortSignal.any([context.signal, stopped.signal]);
  const checkpoint = async (stage?: TransferRow["stage"], checks?: TransferCheck[]) => {
    signal.throwIfAborted();
    const updated =
      await sql`UPDATE grids.transfers SET updated_at=now(),stage=coalesce(${stage ?? null},stage),checks=coalesce(${checks ? JSON.stringify(checks) : null}::text::jsonb,checks)
      WHERE id=${id}::uuid AND status='running' AND run_token=${token}::uuid AND attempt=${attempt} AND expires_at>now() RETURNING id`;
    if (!updated.length) throw new Stopped();
    await context.heartbeat();
  };
  let pulse: Promise<void> | undefined;
  // runtime-timer: Renew an in-flight job lease even during a worker rebuild or an RSQL request; drain owns its lifetime.
  const timer = setInterval(
    () => {
      if (pulse) return;
      pulse = checkpoint()
        .catch((error) => stopped.abort(error))
        .finally(() => {
          pulse = undefined;
        });
    },
    Math.max(1, Math.floor(leaseMs / 3)),
  );
  try {
    if (row.kind === "export") await exportTransfer(row, token, signal, checkpoint);
    else await importTransfer(row, token, signal, checkpoint);
  } catch (error) {
    if (error instanceof Stopped || (error instanceof Error && error.message === "transfer_stopped")) return;
    if (context.signal.aborted) {
      // An orderly drain releases its claim without consuming a stale-worker recovery.
      const released = await sql`UPDATE grids.transfers SET status='queued',run_token=NULL,dispatched_at=NULL,updated_at=now()
        WHERE id=${id}::uuid AND status='running' AND run_token=${token}::uuid RETURNING id`;
      if (!released.length) return;
      throw error;
    }
    const cause = error instanceof GridsDbError || error instanceof RsqlTransportError ? error.code : undefined;
    const code = transferErrorCode(cause);
    const retryable = ["unavailable", "rsql_unavailable", "rsql_timeout"].includes(code);
    const interruptedRebuild = ["rebuild_timeout", "rebuild_killed"].includes(code);
    const details = error instanceof GridsDbError ? error.details : undefined;
    const mismatch: TransferCheck[] | null =
      code === "sum_mismatch" && details?.record && details.field && details.list
        ? [
            { code: "is-base", state: "done" },
            { code: "readable", state: "done", tables: details.tables, records: details.records },
            { code: "sums", state: "failed" },
            { code: "sum-mismatch", state: "failed", record: details.record, field: details.field, list: details.list },
          ]
        : null;
    const failed = await sql`UPDATE grids.transfers SET status=${retryable ? "queued" : "failed"},error=${code},updated_at=now(),
      dispatched_at=CASE WHEN ${retryable} THEN coalesce(dispatched_at,now()) ELSE NULL END,
      stage=CASE WHEN ${!retryable && row.stage === "publish"} THEN 'validate' ELSE stage END,
      candidate=CASE WHEN ${!retryable && row.stage === "publish"} THEN NULL ELSE candidate END,
      checks=CASE WHEN ${mismatch ? JSON.stringify(mismatch) : null}::text IS NOT NULL THEN ${mismatch ? JSON.stringify(mismatch) : null}::text::jsonb
        WHEN ${retryable} THEN checks WHEN ${interruptedRebuild}
        THEN coalesce((SELECT jsonb_agg(c) FROM jsonb_array_elements(checks) c WHERE c->>'state'='done'),'[]'::jsonb)
        WHEN ${code}='foreign_triggers'
        THEN '[{"code":"foreign-triggers","state":"failed"}]'::jsonb
        ELSE coalesce((SELECT jsonb_agg(CASE WHEN c->>'state'='running' THEN c || '{"state":"failed"}'::jsonb ELSE c END)
          FROM jsonb_array_elements(checks) c),'[]'::jsonb) END
      WHERE id=${id}::uuid AND status='running' AND run_token=${token}::uuid RETURNING id`;
    if (!failed.length) return;
    if (retryable) throw error;
    log.warn("Transfer failed; its visible result offers retry", {
      id,
      code,
      cause,
      error: error instanceof Error ? error.message : String(error),
      ...(error instanceof TransferRebuildError ? error.diagnostics : {}),
    });
  } finally {
    clearInterval(timer);
    await pulse;
  }
}

type Checkpoint = (stage?: TransferRow["stage"], checks?: TransferCheck[]) => Promise<void>;

async function exportTransfer(row: TransferRow, token: string, signal: AbortSignal, checkpoint: Checkpoint) {
  if (!hasPermission(await transferReadPermission(row), "read")) throw new GridsDbError("Source access was revoked.", "access_revoked");
  const [base] = await sql<
    { object: string | null }[]
  >`SELECT object FROM grids.bases WHERE id=${row.source_base_id}::uuid AND deleted_at IS NULL`;
  if (!base) throw new GridsDbError("The source base was removed.", "not_found");
  const db = await connectRsql(GRIDS_RSQL_BUDGETS).database(base.object ?? row.source_base_id!, { signal });
  const overview = unwrap(await db.overview.get(), "unavailable");
  const budget = Math.min(overview.storage.quota_bytes, Number(row.max_bytes));
  if (!Number.isSafeInteger(budget) || budget <= 0) throw new GridsDbError("The base has no storage budget.", "too_large");
  await checkpoint("snapshot");
  // An interrupted VACUUM snapshot restarts as a whole; never append bytes from two database generations.
  await sql.begin(async (tx) => {
    const current =
      await tx`SELECT id FROM grids.transfers WHERE id=${row.id}::uuid AND status='running' AND run_token=${token}::uuid FOR UPDATE`;
    if (!current.length) throw new Stopped();
    await tx`DELETE FROM grids.transfer_chunks WHERE transfer_id=${row.id}::uuid AND side='output'`;
    await tx`UPDATE grids.transfers SET bytes=0,output_chunks=0,max_bytes=${budget} WHERE id=${row.id}::uuid`;
  });
  const response = unwrap(await db.export(), "export");
  if (!response.body) throw new GridsDbError("No snapshot body.", "export");
  await withFileSnapshot(
    response.body,
    budget,
    fileObjects(row.source_base_id!, async () => budget, signal),
    "export",
    async (snapshot) => {
      const reader = snapshot.stream().getReader();
      let bytes = 0;
      let part = 0;
      const buffer = new Uint8Array(TRANSFER_CHUNK_BYTES);
      let filled = 0;
      const storeChunk = async (body: Uint8Array) => {
        await checkpoint();
        await sql.begin(async (tx) => {
          const current =
            await tx`SELECT id FROM grids.transfers WHERE id=${row.id}::uuid AND status='running' AND run_token=${token}::uuid FOR UPDATE`;
          if (!current.length) throw new Stopped();
          await tx`INSERT INTO grids.transfer_chunks VALUES(${row.id}::uuid,'output',${part},${Buffer.from(body)})`;
          await tx`UPDATE grids.transfers SET output_chunks=output_chunks+1,bytes=bytes+${body.byteLength},updated_at=now() WHERE id=${row.id}::uuid`;
        });
        part++;
      };
      try {
        while (true) {
          signal.throwIfAborted();
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > budget) throw new GridsDbError("The snapshot exceeds the base storage budget.", "too_large");
          for (let offset = 0; offset < chunk.value.byteLength; ) {
            const take = Math.min(TRANSFER_CHUNK_BYTES - filled, chunk.value.byteLength - offset);
            buffer.set(chunk.value.subarray(offset, offset + take), filled);
            filled += take;
            offset += take;
            if (filled === TRANSFER_CHUNK_BYTES) {
              await storeChunk(buffer);
              filled = 0;
            }
          }
        }
        if (filled) await storeChunk(buffer.subarray(0, filled));
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    },
    signal,
    checkpoint,
  );
  await checkpoint();
  if (!hasPermission(await transferReadPermission(row), "read")) throw new GridsDbError("Source access was revoked.", "access_revoked");
  await sql`UPDATE grids.transfers SET status='ready',stage='done',reserved_bytes=greatest(${TRANSFER_CHUNK_BYTES},bytes),updated_at=now()
    WHERE id=${row.id}::uuid AND status='running' AND run_token=${token}::uuid`;
}

async function importTransfer(row: TransferRow, token: string, signal: AbortSignal, checkpoint: Checkpoint) {
  const host = new PlatformHost(async () => Number(row.max_bytes), signal);
  if (row.stage === "publish" && row.candidate) {
    await checkpoint("publish");
    await verify(await GridsBase.open(await host.open(row.candidate), () => row.created_at.toISOString()));
    await host.finishErasure(row.candidate, AbortSignal.any([signal, AbortSignal.timeout(GRIDS_RSQL_BUDGETS.exportMs)]));
    await checkpoint();
    await publishImportedBase(row, token);
    return;
  }
  await checkpoint("validate", [{ code: "is-base", state: "running" }]);
  // A fresh build cannot retain older attempts indefinitely. One current candidate plus the bounded
  // stale takeovers fits this page. One extra entry distinguishes a full page from more work.
  const cleanupLimit = TRANSFER_MAX_RECOVERIES + 1;
  const previous = await connectRsql(GRIDS_RSQL_BUDGETS).objects(`${row.target_base_id}:g0.`, { limit: cleanupLimit + 1, signal });
  for (const candidate of previous.slice(0, cleanupLimit)) {
    await checkpoint();
    await host.remove(candidate, { backup: false, signal });
  }
  if (previous.length > cleanupLimit)
    throw new GridsDbError("Old import attempts were removed; retry to continue.", "import_cleanup_pending");
  await withTransferFiles(async ({ input, output }) => {
    // Only one Postgres chunk is resident; SQLite and the RSQL upload work from caller-owned files.
    const file = await open(input, "r+");
    let offset = 0;
    try {
      for (let part = 0; part < row.input_chunks; part++) {
        await checkpoint();
        const [chunk] = await sql<
          { body: Uint8Array }[]
        >`SELECT body FROM grids.transfer_chunks WHERE transfer_id=${row.id}::uuid AND side='input' AND part=${part}`;
        if (!chunk || offset + chunk.body.byteLength > Number(row.expected_bytes))
          throw new GridsDbError("Incomplete upload.", "upload_incomplete");
        await file.writeFile(chunk.body);
        offset += chunk.body.byteLength;
      }
    } finally {
      await file.close();
    }
    if (offset !== Number(row.expected_bytes)) throw new GridsDbError("Incomplete upload.", "upload_incomplete");
    const { tables, records, searchRecords } = await rebuildTransferFile(input, output, Number(row.max_bytes), signal);
    const checks: TransferCheck[] = [
      { code: "is-base", state: "done" },
      { code: "readable", state: "done", tables, records },
      { code: "sums", state: "done" },
      { code: "search", state: "running", done: 0, total: searchRecords },
    ];
    await checkpoint("install", checks);
    const candidate = `${row.target_base_id}:g0.${token}`;
    await sql`UPDATE grids.transfers SET candidate=${candidate} WHERE id=${row.id}::uuid AND run_token=${token}::uuid AND status='running'`;
    const installSignal = AbortSignal.any([signal, AbortSignal.timeout(IMPORT_INSTALL_MS)]);
    const installHost = new PlatformHost(async () => Number(row.max_bytes), installSignal);
    let done = 0;
    let lastStep = 0;
    let lastAt = performance.now();
    const imported = await GridsBase.open(
      await installHost.importFile(candidate, Bun.file(output).stream(), async (count) => {
        done += count;
        if (done > searchRecords) throw new GridsDbError("Search progress exceeds its checked row count.", "import");
        const step = searchRecords ? Math.floor((100 * done) / searchRecords) : 100;
        // One visible integer percentage per second at most (and at most 100 per job), never one update per row.
        // Counters come from existing SQLite batches; the subprocess's per-row copy never contacts Postgres.
        if (step > lastStep && performance.now() - lastAt >= 1000 && done < searchRecords) {
          checks[3] = { code: "search", state: "running", done, total: searchRecords };
          await checkpoint("install", checks);
          lastStep = step;
          lastAt = performance.now();
        }
      }),
      () => row.created_at.toISOString(),
    );
    if (done !== searchRecords) throw new GridsDbError("Search progress does not match its checked row count.", "import");
    await verify(imported);
    // A file's old delivery cursor, restore lock and backup belong to its source installation. No historical event is replayed.
    await imported.store.transaction([
      { sql: "DELETE FROM grids_meta WHERE key IN ('retired','backup','expect')" },
      {
        sql: "INSERT INTO grids_meta(key,value) VALUES ('events_sent',CAST((SELECT coalesce(max(id),0) FROM grids_audit) AS TEXT)) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      },
    ]);
    const completed: TransferCheck[] = [
      { code: "is-base", state: "done" },
      { code: "readable", state: "done", tables, records },
      { code: "sums", state: "done" },
      { code: "search", state: "done", done, total: searchRecords },
    ];
    await checkpoint("publish", completed);
    await publishImportedBase({ ...row, candidate }, token);
  });
}

/** Recovery is bounded to one indexed page. Expired artifacts remain a visible expired result. */
export async function reconcileTransfers(signal = new AbortController().signal, now = new Date(), leaseMs = CLAIM_MS): Promise<void> {
  signal.throwIfAborted();
  await sweepScratch();
  const expired = await sql<{ id: string; status: TransferRow["status"] }[]>`SELECT id,status FROM grids.transfers
    WHERE expires_at<=${now} AND status<>'expired' ORDER BY expires_at,id LIMIT 100`;
  for (const row of expired) {
    signal.throwIfAborted();
    if (backgroundWork.paused()) return;
    // Both changes commit together: a failed cleanup remains eligible for the next recovery tick.
    await sql.begin((tx) => expireTransfers([row.id], [row.status], now, tx));
  }
  await sql`UPDATE grids.transfers SET recoveries=recoveries+1,
    status=CASE WHEN recoveries+1>=${TRANSFER_MAX_RECOVERIES} THEN 'failed' ELSE 'queued' END,
    error=CASE WHEN recoveries+1>=${TRANSFER_MAX_RECOVERIES} THEN 'stalled' ELSE 'claim_lost' END,
    run_token=NULL,dispatched_at=NULL,updated_at=now()
    WHERE id IN (SELECT id FROM grids.transfers WHERE status='running' AND expires_at>${now}
      AND updated_at<now()-${leaseMs}*interval '1 millisecond' ORDER BY updated_at,id LIMIT 100)
      AND status='running' AND updated_at<now()-${leaseMs}*interval '1 millisecond'`;
  if (!backgroundWork.paused()) await submitTransfer(undefined, true);
}

let worker: SyncWorker | undefined;
let interval: ReturnType<typeof startRuntimeInterval> | undefined;
async function sweepScratch(): Promise<void> {
  await sweepTransferFiles().catch((error) =>
    log.warn("Transfer scratch sweep failed; the next tick retries", { error: error instanceof Error ? error.message : String(error) }),
  );
}
export async function startV2Transfers(): Promise<void> {
  if (worker) return;
  try {
    await sweepScratch();
    worker = await transferJob().process(
      {
        concurrency: 1,
        onError: async ({ context }) => {
          if (context.attempt < delivery.maxAttempts) return { action: "retry" };
          await sql`UPDATE grids.transfers SET status='failed',error=coalesce(error,'worker_stopped'),updated_at=now()
      WHERE id=${context.input.id}::uuid AND attempt=${context.input.attempt}
        AND (status='queued' OR (status='running' AND updated_at<now()-${CLAIM_MS}*interval '1 millisecond'))`;
          return { action: "dead_letter", reason: "transfer_failed" };
        },
      },
      async (context) => {
        await runTransfer(context.input.id, context.input.attempt, context);
        await submitTransfer(undefined, true).catch((error) =>
          log.warn("Next transfer dispatch failed; recovery retries", { error: error instanceof Error ? error.message : String(error) }),
        );
      },
    );
    interval = startRuntimeInterval({
      intervalMs: 60_000,
      run: reconcileTransfers,
      runNow: false,
      onError: (error) =>
        log.warn("Transfer recovery failed; the next tick retries", { error: error instanceof Error ? error.message : String(error) }),
    });
    await reconcileTransfers();
  } catch (error) {
    await stopV2Transfers();
    throw error;
  }
}
export async function stopV2Transfers(): Promise<void> {
  const current = worker;
  worker = undefined;
  current?.stop();
  await stopRuntimeResources([
    async () => {
      await interval?.stop();
      interval = undefined;
    },
    stopTransferSweep,
    async () => {
      await current?.drain({ timeoutMs: CLAIM_MS });
    },
  ]);
}
