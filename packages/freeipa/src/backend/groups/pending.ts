import { lazySync, sql } from "@k2b/cloud";
import {
  ReleaseHandleInputSchema,
  SourceGroupRemoveInputSchema,
  SourceGroupUpsertInputSchema,
  SourceMembershipsInputSchema,
} from "@k2b/cloud/contracts";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server";
import { accountSource } from "@k2b/cloud/services";
import type { Worker } from "@k2b/sync";
import { z } from "zod";
import type { PendingRow } from "./store";

export type PendingSource = Pick<typeof accountSource, "setMemberships" | "upsertGroup" | "removeGroup" | "releaseHandle">;
const ACK_WAIT_MS = 180_000;
// Core budgets a foreground call to half the app's idle timeout; leave two calls of headroom before this job's ACK.
export const PENDING_BATCH_SIZE = Math.max(1, Math.floor(ACK_WAIT_MS / ((REQUEST_IDLE_TIMEOUT_SECONDS * 1_000) / 2)) - 2);

/** One fair, bounded batch. Neither a Core 503 (possibly committed) nor a conflict acknowledges a row. */
export const drainPending = async (source: PendingSource = accountSource, limit = PENDING_BATCH_SIZE, signal?: AbortSignal) => {
  const batchSize = Math.min(PENDING_BATCH_SIZE, Math.max(1, Math.floor(limit)));
  const [state] = await sql<{ sync_due: boolean; remaining: number; unattempted: number }[]>`SELECT
    COALESCE((SELECT sync_due FROM freeipa.directory_state), true) AS sync_due,
    (SELECT count(*)::int FROM freeipa.core_pending) AS remaining,
    (SELECT count(*)::int FROM freeipa.core_pending WHERE attempted_at IS NULL) AS unattempted`;
  // Concurrent RPCs can commit out of directory order. Keep their rows durable until a complete read reopens the gates;
  // its newer observation wins in Core before these older payloads are retried.
  if (state?.sync_due) return { attempted: 0, done: 0, failed: 0, remaining: state.remaining, unattempted: state.unattempted, held: true };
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
      } else if (row.kind === "account") {
        const answer = await source.setMemberships(SourceMembershipsInputSchema.parse(row.payload));
        if (!answer.ok) failure = answer.error.code;
        else if (answer.data.conflicts.length) failure = JSON.stringify({ conflicts: answer.data.conflicts });
      } else {
        const answer = await source.upsertGroup(SourceGroupUpsertInputSchema.parse(row.payload));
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
      const removed =
        await sql`DELETE FROM freeipa.core_pending WHERE kind = ${row.kind} AND external_id = ${row.external_id} AND revision = ${row.revision}::uuid RETURNING external_id`;
      done += removed.length;
    }
  }
  const [count] = await sql<{ remaining: number; unattempted: number }[]>`SELECT count(*)::int AS remaining,
    count(*) FILTER (WHERE attempted_at IS NULL)::int AS unattempted FROM freeipa.core_pending`;
  return { attempted: rows.length, done, failed, remaining: count?.remaining ?? 0, unattempted: count?.unattempted ?? 0, held: false };
};

/** Continue through untouched work before backing off on rows that cannot make progress. */
export const pendingDecision = (result: Awaited<ReturnType<typeof drainPending>>): "hold" | "submit" | "retry" | "done" => {
  if (result.held) return "hold";
  if (result.remaining && (result.done > 0 || result.unattempted > 0)) return "submit";
  if (result.done === 0 && result.failed > 0) return "retry";
  return "done";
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
      const decision = pendingDecision(result);
      if (decision === "retry") throw new Error(`Cloud is still applying ${result.remaining} FreeIPA changes; retry the pending delivery.`);
      if (decision === "submit") await corePendingRuntime.submit();
    });
    await corePendingRuntime.submit(); // durable rows also survive a process stop before job submission
  },
  stop: async () => {
    await worker?.drain();
    worker = undefined;
  },
  submit: () => job().submit({ key: `pending:${crypto.randomUUID()}`, input: undefined }),
};
