import { lazySync, sql } from "@k2b/cloud";
import { hasPermission } from "@k2b/cloud/server";
import { backgroundWork, logger, startRuntimeInterval, stopRuntimeResources } from "@k2b/cloud/services";
import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import type { Worker } from "@k2b/sync";
import { GridsBase, importBase, verify } from "../engine/base";
import { unwrap } from "../engine/rsql-store";
import { GridsDbError } from "../engine/store";
import { GRIDS_RSQL_BUDGETS, PlatformHost } from "./platform-store";
import { TRANSFER_CHUNK_BYTES, type TransferCheck } from "./transfer-contracts";
import { checkTransferFile } from "./transfer-file";
import { loadTransfer, publishImportedBase, type TransferRow, transferReadPermission } from "./transfers";

const log = logger("grids:v2-transfers");
/** A claim outlives one RSQL export or import request plus the next statement. */
const CLAIM_MS = GRIDS_RSQL_BUDGETS.exportMs + 2 * GRIDS_RSQL_BUDGETS.statementMs;
const delivery = { ackWaitMs: CLAIM_MS, maxAttempts: 3, maxInFlight: 1, backoffMs: [1000, 5000] };
const transferJob = lazySync((sync) => sync.job<{ id: string; attempt: number }>({ id: "grids:v2-transfer", delivery }));
type Context = { signal: AbortSignal; heartbeat(): Promise<void>; resubmit?(options: { delayMs: number }): void };
class Stopped extends Error {}

/** A stable job key is only a wakeup; the database is the intent and result, including after queue retention. */
export async function submitTransfer(id: string): Promise<void> {
  const row = await loadTransfer(id);
  if (!row || row.status !== "queued") return;
  try {
    await transferJob().submit({ key: `${id}:${row.attempt}`, input: { id, attempt: row.attempt }, coalesce: true });
  } catch (error) {
    await sql`UPDATE grids.v2_transfers SET status='failed',error='queue_unavailable',updated_at=now()
      WHERE id=${id}::uuid AND status='queued' AND attempt=${row.attempt}`;
    log.warn("Transfer could not be queued; the caller can retry", { id, error: error instanceof Error ? error.message : String(error) });
  }
}

/** Claims are fenced in Postgres, so a late worker cannot publish after retry, cancellation or another claim. */
export async function runTransfer(id: string, attempt: number, context: Context): Promise<void> {
  context.signal.throwIfAborted();
  const token = crypto.randomUUID();
  const [row] = await sql<TransferRow[]>`UPDATE grids.v2_transfers SET status='running',run_token=${token}::uuid,updated_at=now(),error=NULL
    WHERE id=${id}::uuid AND attempt=${attempt} AND expires_at>now() AND
      (status='queued' OR (status='running' AND updated_at < now() - ${CLAIM_MS} * interval '1 millisecond')) RETURNING *`;
  if (!row) {
    const pending = await loadTransfer(id);
    if (pending?.status === "running" && pending.attempt === attempt) context.resubmit?.({ delayMs: CLAIM_MS });
    return;
  }
  const checkpoint = async (stage?: TransferRow["stage"], checks?: TransferCheck[]) => {
    context.signal.throwIfAborted();
    const updated =
      await sql`UPDATE grids.v2_transfers SET updated_at=now(),stage=coalesce(${stage ?? null},stage),checks=coalesce(${checks ? JSON.stringify(checks) : null}::text::jsonb,checks)
      WHERE id=${id}::uuid AND status='running' AND run_token=${token}::uuid AND attempt=${attempt} AND expires_at>now() RETURNING id`;
    if (!updated.length) throw new Stopped();
    await context.heartbeat();
  };
  try {
    if (row.kind === "export") await exportTransfer(row, token, context.signal, checkpoint);
    else await importTransfer(row, token, context.signal, checkpoint);
  } catch (error) {
    if (error instanceof Stopped || (error instanceof Error && error.message === "transfer_stopped")) return;
    if (context.signal.aborted) {
      // Maintenance/process stop leaves a recoverable checkpoint. NATS redelivers after this claim expires.
      const released = await sql`UPDATE grids.v2_transfers SET updated_at=now()-${CLAIM_MS}*interval '1 millisecond'
        WHERE id=${id}::uuid AND status='running' AND run_token=${token}::uuid RETURNING id`;
      if (!released.length) return;
      throw error;
    }
    const code = error instanceof GridsDbError || error instanceof RsqlTransportError ? error.code : "transfer_failed";
    const retryable = ["unavailable", "rsql_unavailable", "rsql_timeout"].includes(code);
    const failed = await sql`UPDATE grids.v2_transfers SET status=${retryable ? "queued" : "failed"},error=${code},updated_at=now(),
      checks=CASE WHEN ${retryable} THEN checks WHEN ${code}='foreign_triggers'
        THEN '[{"code":"foreign-triggers","state":"failed"}]'::jsonb
        ELSE coalesce((SELECT jsonb_agg(CASE WHEN c->>'state'='running' THEN c || '{"state":"failed"}'::jsonb ELSE c END)
          FROM jsonb_array_elements(checks) c),'[]'::jsonb) END
      WHERE id=${id}::uuid AND status='running' AND run_token=${token}::uuid RETURNING id`;
    if (!failed.length) return;
    if (retryable) throw error;
    log.warn("Transfer failed; its visible result offers retry", {
      id,
      code,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

type Checkpoint = (stage?: TransferRow["stage"], checks?: TransferCheck[]) => Promise<void>;

async function exportTransfer(row: TransferRow, token: string, signal: AbortSignal, checkpoint: Checkpoint) {
  if (!hasPermission(await transferReadPermission(row), "read")) throw new GridsDbError("Source access was revoked.", "access_revoked");
  const [base] = await sql<{ object: string | null }[]>`SELECT object FROM grids.v2_bases WHERE id=${row.source_base_id}::uuid`;
  if (!base) throw new GridsDbError("The source base was removed.", "not_found");
  const db = await connectRsql(GRIDS_RSQL_BUDGETS).database(base.object ?? row.source_base_id!, { signal });
  const overview = unwrap(await db.overview.get(), "unavailable");
  const budget = overview.storage.quota_bytes;
  if (!Number.isSafeInteger(budget) || budget <= 0) throw new GridsDbError("The base has no storage budget.", "too_large");
  await checkpoint("snapshot");
  // An interrupted VACUUM snapshot restarts as a whole; never append bytes from two database generations.
  await sql.begin(async (tx) => {
    const current =
      await tx`SELECT id FROM grids.v2_transfers WHERE id=${row.id}::uuid AND status='running' AND run_token=${token}::uuid FOR UPDATE`;
    if (!current.length) throw new Stopped();
    await tx`DELETE FROM grids.v2_transfer_chunks WHERE transfer_id=${row.id}::uuid AND side='output'`;
    await tx`UPDATE grids.v2_transfers SET bytes=0,output_chunks=0,max_bytes=${budget} WHERE id=${row.id}::uuid`;
  });
  const response = unwrap(await db.export(), "export");
  if (!response.body) throw new GridsDbError("No snapshot body.", "export");
  const reader = response.body.getReader();
  let bytes = 0;
  let part = 0;
  const buffer = new Uint8Array(TRANSFER_CHUNK_BYTES);
  let filled = 0;
  const storeChunk = async (body: Uint8Array) => {
    await checkpoint();
    await sql.begin(async (tx) => {
      const current =
        await tx`SELECT id FROM grids.v2_transfers WHERE id=${row.id}::uuid AND status='running' AND run_token=${token}::uuid FOR UPDATE`;
      if (!current.length) throw new Stopped();
      await tx`INSERT INTO grids.v2_transfer_chunks VALUES(${row.id}::uuid,'output',${part},${Buffer.from(body)})`;
      await tx`UPDATE grids.v2_transfers SET output_chunks=output_chunks+1,bytes=bytes+${body.byteLength},updated_at=now() WHERE id=${row.id}::uuid`;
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
  await checkpoint();
  if (!hasPermission(await transferReadPermission(row), "read")) throw new GridsDbError("Source access was revoked.", "access_revoked");
  await sql`UPDATE grids.v2_transfers SET status='ready',stage='done',updated_at=now()
    WHERE id=${row.id}::uuid AND status='running' AND run_token=${token}::uuid`;
}

async function importTransfer(row: TransferRow, token: string, signal: AbortSignal, checkpoint: Checkpoint) {
  const host = new PlatformHost(async () => Number(row.max_bytes), signal);
  if (row.stage === "publish" && row.candidate) {
    await checkpoint("publish");
    await verify(await GridsBase.open(await host.open(row.candidate), () => row.created_at.toISOString()));
    await checkpoint();
    await publishImportedBase(row, token);
    return;
  }
  await checkpoint("validate", [{ code: "is-base", state: "running" }]);
  // The engine rebuilds a private SQLite file. Its peak input is bounded by the base quota; one transfer runs at a time.
  const file = new Uint8Array(Number(row.expected_bytes));
  let offset = 0;
  for (let part = 0; part < row.input_chunks; part++) {
    await checkpoint();
    const [chunk] = await sql<
      { body: Uint8Array }[]
    >`SELECT body FROM grids.v2_transfer_chunks WHERE transfer_id=${row.id}::uuid AND side='input' AND part=${part}`;
    if (!chunk || offset + chunk.body.byteLength > file.byteLength) throw new GridsDbError("Incomplete upload.", "import");
    file.set(chunk.body, offset);
    offset += chunk.body.byteLength;
  }
  if (offset !== file.byteLength) throw new GridsDbError("Incomplete upload.", "import");
  checkTransferFile(file);
  await checkpoint("install", [
    { code: "is-base", state: "done" },
    { code: "readable", state: "done" },
    { code: "sums", state: "running" },
  ]);
  const candidate = `${row.target_base_id}:g0.${token}`;
  await sql`UPDATE grids.v2_transfers SET candidate=${candidate} WHERE id=${row.id}::uuid AND run_token=${token}::uuid AND status='running'`;
  const imported = await importBase(host, candidate, file, () => row.created_at.toISOString(), { bytes: Number(row.max_bytes) });
  // A file's old delivery cursor, restore lock and backup belong to its source installation. No historical event is replayed.
  await imported.store.transaction([
    { sql: "DELETE FROM grids_meta WHERE key IN ('retired','backup','expect')" },
    {
      sql: "INSERT INTO grids_meta(key,value) VALUES ('events_sent',CAST((SELECT coalesce(max(id),0) FROM grids_audit) AS TEXT)) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    },
  ]);
  const completed: TransferCheck[] = [
    { code: "is-base", state: "done" },
    { code: "readable", state: "done" },
    { code: "sums", state: "done" },
    { code: "search", state: "done" },
  ];
  await checkpoint("publish", completed);
  await publishImportedBase({ ...row, candidate }, token);
}

/** Recovery is bounded to one indexed page. Expired artifacts remain a visible expired result. */
export async function reconcileTransfers(signal = new AbortController().signal, now = new Date()): Promise<void> {
  signal.throwIfAborted();
  const expired = await sql<{ id: string }[]>`SELECT id FROM grids.v2_transfers
    WHERE expires_at<=${now} AND status<>'expired' ORDER BY expires_at,id LIMIT 100`;
  for (const row of expired) {
    signal.throwIfAborted();
    if (backgroundWork.paused()) return;
    // Both changes commit together: a failed cleanup remains eligible for the next recovery tick.
    await sql.begin(async (tx) => {
      await tx`UPDATE grids.v2_transfers SET status='expired',error='artifact_expired',updated_at=now() WHERE id=${row.id}::uuid`;
      await tx`DELETE FROM grids.v2_transfer_chunks WHERE transfer_id=${row.id}::uuid`;
    });
  }
  const pending = await sql<{ id: string; status: string }[]>`SELECT id,status FROM grids.v2_transfers
    WHERE status IN ('queued','running') AND expires_at>${now} ORDER BY updated_at,id LIMIT 100`;
  for (const row of pending) {
    signal.throwIfAborted();
    if (backgroundWork.paused()) return;
    if (row.status === "running")
      await sql`UPDATE grids.v2_transfers SET status='queued',updated_at=now()
      WHERE id=${row.id}::uuid AND status='running' AND updated_at<now()-${CLAIM_MS}*interval '1 millisecond'`;
    await submitTransfer(row.id);
  }
}

let worker: Worker | undefined;
let interval: ReturnType<typeof startRuntimeInterval> | undefined;
export async function startV2Transfers(): Promise<void> {
  if (worker) return;
  worker = await transferJob().process(
    {
      concurrency: 1,
      onError: async ({ context }) => {
        if (context.attempt < delivery.maxAttempts) return { action: "retry" };
        await sql`UPDATE grids.v2_transfers SET status='failed',error='worker_stopped',updated_at=now()
      WHERE id=${context.input.id}::uuid AND attempt=${context.input.attempt}
        AND (status='queued' OR (status='running' AND updated_at<now()-${CLAIM_MS}*interval '1 millisecond'))`;
        return { action: "dead_letter", reason: "transfer_failed" };
      },
    },
    (context) => runTransfer(context.input.id, context.input.attempt, context),
  );
  interval = startRuntimeInterval({
    intervalMs: 60_000,
    run: reconcileTransfers,
    runNow: false,
    onError: (error) =>
      log.warn("Transfer recovery failed; the next tick retries", { error: error instanceof Error ? error.message : String(error) }),
  });
  try {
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
    async () => {
      await current?.drain({ timeoutMs: CLAIM_MS });
    },
  ]);
}
