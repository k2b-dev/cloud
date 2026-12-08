import { lazySync, sql } from "@k2b/cloud";
import {
  ReleaseHandleInputSchema,
  SourceGroupRemoveInputSchema,
  SourceGroupUpsertInputSchema,
  SourceUpsertInputSchema,
} from "@k2b/cloud/contracts";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server";
import { accountSource } from "@k2b/cloud/services";
import type { Worker } from "@k2b/sync";
import { z } from "zod";
import type { PendingRow } from "./store";

export type PendingSource = Pick<typeof accountSource, "upsert" | "upsertGroup" | "removeGroup" | "releaseHandle">;
const ACK_WAIT_MS = 180_000;
// Core budgets a foreground call to half the app's idle timeout; leave two calls of headroom before this job's ACK.
export const PENDING_BATCH_SIZE = Math.floor(ACK_WAIT_MS / ((REQUEST_IDLE_TIMEOUT_SECONDS * 1_000) / 2)) - 2;

/** One fair, bounded batch. Neither a Core 503 (possibly committed) nor a conflict acknowledges a row. */
export const drainPending = async (source: PendingSource = accountSource, limit = PENDING_BATCH_SIZE, signal?: AbortSignal) => {
  const batchSize = Math.min(PENDING_BATCH_SIZE, Math.max(1, Math.floor(limit)));
  const [state] = await sql<{ sync_due: boolean; remaining: number }[]>`SELECT
    COALESCE((SELECT sync_due FROM freeipa.directory_state), true) AS sync_due,
    (SELECT count(*)::int FROM freeipa.core_pending) AS remaining`;
  // Concurrent RPCs can commit out of directory order. Keep their rows durable until a complete read reopens the gates;
  // its newer observation wins in Core before these older payloads are retried.
  if (state?.sync_due) return { attempted: 0, done: 0, failed: state.remaining, remaining: state.remaining };
  const rows = await sql<PendingRow[]>`SELECT kind, external_id, revision, payload, observed_at FROM freeipa.core_pending
    ORDER BY attempted_at NULLS FIRST, created_at, kind, external_id LIMIT ${batchSize}`;
  let failed = 0;
  let done = 0;
  for (const row of rows) {
    signal?.throwIfAborted();
    await sql`UPDATE freeipa.core_pending SET attempted_at = now() WHERE kind = ${row.kind} AND external_id = ${row.external_id} AND revision = ${row.revision}::uuid`;
    let failure: string | null = null;
    try {
      if (row.kind === "remove_group") {
        const answer = await source.removeGroup(SourceGroupRemoveInputSchema.parse(row.payload));
        if (!answer.ok) failure = answer.error.code;
      } else if (row.kind === "release_handle") {
        const answer = await source.releaseHandle(ReleaseHandleInputSchema.parse(row.payload));
        if (!answer.ok) failure = answer.error.code;
      } else {
        const answer =
          row.kind === "account"
            ? await source.upsert(SourceUpsertInputSchema.parse(row.payload))
            : await source.upsertGroup(SourceGroupUpsertInputSchema.parse(row.payload));
        if (!answer.ok) failure = answer.error.code;
        else if (answer.data.conflicts.length || answer.data.protectedAdmins.length)
          failure = JSON.stringify({ conflicts: answer.data.conflicts, protectedAdmins: answer.data.protectedAdmins });
      }
    } catch (error) {
      failure = error instanceof z.ZodError ? "invalid_pending_payload" : "account_source_unavailable";
    }
    if (failure) {
      failed += 1;
      await sql`UPDATE freeipa.core_pending SET failure = ${failure}
        WHERE kind = ${row.kind} AND external_id = ${row.external_id} AND revision = ${row.revision}::uuid`;
    } else {
      await sql`DELETE FROM freeipa.core_pending WHERE kind = ${row.kind} AND external_id = ${row.external_id} AND revision = ${row.revision}::uuid`;
      done += 1;
    }
  }
  const [count] = await sql<{ remaining: number }[]>`SELECT count(*)::int AS remaining FROM freeipa.core_pending`;
  return { attempted: rows.length, done, failed, remaining: count?.remaining ?? 0 };
};

const job = lazySync((sync) =>
  sync.job<void>({
    id: "freeipa:core-pending",
    delivery: { ackWaitMs: ACK_WAIT_MS, maxAttempts: 3, backoffMs: [1_000, 2_000] },
  }),
);
let worker: Worker | undefined;
export const corePendingRuntime = {
  start: async () => {
    if (worker) return;
    worker = await job().process({}, async (context) => {
      const result = await drainPending(accountSource, PENDING_BATCH_SIZE, context.signal);
      if (result.failed) throw new Error(`Cloud is still applying ${result.remaining} FreeIPA changes; retry the pending delivery.`);
      if (result.remaining) await corePendingRuntime.submit();
    });
    await corePendingRuntime.submit(); // durable rows also survive a process stop before job submission
  },
  stop: async () => {
    await worker?.drain();
    worker = undefined;
  },
  submit: () => job().submit({ key: `pending:${crypto.randomUUID()}`, input: undefined }),
};
