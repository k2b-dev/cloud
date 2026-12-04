import { randomUUID } from "node:crypto";
import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";

import type { HydrationProbe } from "./hydration-candidates";

type StoredProbe = HydrationProbe & { jobId: string; quietUntil?: string };

const log = logger("mail:hydration");

/** One current generation and one merged trailing request per mailbox, including across restarts. */
export type MailboxHydrationWork = { mailbox_id: string; job_id: string };

export const requestMailboxHydration = async (
  db: typeof sql,
  mailboxId: string,
  options: { retry?: boolean; foreground?: boolean; resume?: boolean } = {},
): Promise<MailboxHydrationWork> => {
  const [work] = await db<MailboxHydrationWork[]>`
    INSERT INTO mail.hydration_work (mailbox_id, job_id, queued_at, retry_requested, foreground_requested)
    VALUES (${mailboxId}::uuid, ${randomUUID()}::uuid, clock_timestamp(), ${options.retry === true}, ${options.foreground === true})
    ON CONFLICT (mailbox_id) DO UPDATE SET
      job_id = COALESCE(hydration_work.job_id, EXCLUDED.job_id),
      queued_at = COALESCE(hydration_work.queued_at, EXCLUDED.queued_at),
      published_at = NULL,
      probe = CASE WHEN hydration_work.job_id IS NOT NULL THEN hydration_work.probe ELSE NULL END,
      retry_requested = hydration_work.retry_requested OR (EXCLUDED.retry_requested AND (NOT ${options.resume === true} OR hydration_work.job_id IS NULL)),
      foreground_requested = hydration_work.foreground_requested OR EXCLUDED.foreground_requested,
      requested_again_at = CASE WHEN hydration_work.job_id IS NULL THEN NULL
        WHEN ${options.resume === true} THEN hydration_work.requested_again_at
        ELSE COALESCE(hydration_work.requested_again_at, EXCLUDED.queued_at) END
    RETURNING mailbox_id, job_id
  `;
  if (!work) throw new Error("Mailbox hydration request returned no generation");
  return work;
};

/** Clear covered requests before reading bodies, never after the final pending-body query. */
export const beginMailboxHydration = async (
  work: MailboxHydrationWork,
  deliveryId: string,
): Promise<{ retryBodies: boolean; foregroundBodies: boolean; probe?: HydrationProbe } | null> => {
  const [row] = await sql<{ retry_bodies: boolean; foreground_bodies: boolean; probe: StoredProbe | null }[]>`
    UPDATE mail.hydration_work SET
      delivery_id = ${deliveryId},
      started_at = COALESCE(started_at, clock_timestamp()),
      probe = CASE WHEN requested_again_at IS NOT NULL AND probe->>'jobId' = ${work.job_id}::text
        THEN probe || '{"arrivals": {}}'::jsonb ELSE probe END,
      retry_bodies = retry_bodies OR retry_requested,
      foreground_bodies = foreground_bodies OR foreground_requested,
      retry_requested = false,
      foreground_requested = false,
      requested_again_at = NULL
    WHERE mailbox_id = ${work.mailbox_id}::uuid AND job_id = ${work.job_id}::uuid
    RETURNING retry_bodies, foreground_bodies, probe
  `;
  return row
    ? {
        retryBodies: row.retry_bodies,
        foregroundBodies: row.foreground_bodies,
        ...(row.probe?.jobId === work.job_id
          ? {
              probe: {
                retry: row.probe.retry,
                ...(row.probe.after ? { after: row.probe.after } : {}),
                ...(row.probe.arrivals ? { arrivals: row.probe.arrivals } : {}),
                ...(row.probe.deepNext ? { deepNext: true as const } : {}),
              },
            }
          : {}),
      }
    : null;
};

/**
 * A producer and completion serialize on this row. A request before completion makes a new
 * generation; one after completion starts its own. Neither can join the retiring NATS key.
 */
export const finishMailboxHydration = async (
  work: MailboxHydrationWork,
  more: boolean,
  deliveryId: string,
  continuation?: { probe?: HydrationProbe; retryBodies?: boolean; foregroundBodies?: boolean; quietForMs?: number },
): Promise<void> => {
  const nextJobId = randomUUID();
  const storedProbe = continuation?.probe ? { ...continuation.probe, jobId: nextJobId } : null;
  // Only an arrival batch consumes foreground intent. A deep continuation retains it,
  // including when another background request coalesces while that batch is running.
  await sql`
    UPDATE mail.hydration_work SET
      job_id = CASE WHEN requested_again_at IS NOT NULL OR ${more} THEN ${nextJobId}::uuid ELSE NULL END,
      queued_at = CASE WHEN requested_again_at IS NOT NULL OR ${more} THEN COALESCE(requested_again_at, clock_timestamp()) ELSE NULL END,
      probe = CASE WHEN ${more} THEN ${storedProbe}::jsonb ||
          CASE WHEN requested_again_at IS NOT NULL THEN '{"arrivals": {}}'::jsonb ELSE '{}'::jsonb END
        WHEN requested_again_at IS NOT NULL THEN NULL
        WHEN ${continuation?.quietForMs ?? 0} > 0 THEN jsonb_build_object(
          'retry', false, 'jobId', ${work.job_id}::text,
          'quietUntil', clock_timestamp() + make_interval(secs => ${continuation?.quietForMs ?? 0}::double precision / 1000)
        ) ELSE NULL END,
      requested_again_at = NULL,
      retry_requested = retry_requested OR (${more} AND ${continuation?.retryBodies === true}),
      retry_bodies = false,
      foreground_requested = foreground_requested OR (${more} AND ${continuation?.foregroundBodies === true}),
      foreground_bodies = false,
      delivery_id = NULL,
      started_at = NULL,
      published_at = NULL
    WHERE mailbox_id = ${work.mailbox_id}::uuid AND job_id = ${work.job_id}::uuid AND delivery_id = ${deliveryId}
  `;
};

/** Bounded outbox pass. Failed publication leaves the generation due for the next pass. */
export const publishPendingHydrationWork = async (
  publish: (work: MailboxHydrationWork) => Promise<unknown>,
  mailboxId?: string,
  stopped: () => boolean = () => false,
): Promise<void> => {
  const pending = await sql<MailboxHydrationWork[]>`
    SELECT mailbox_id, job_id FROM mail.hydration_work
    WHERE job_id IS NOT NULL AND published_at IS NULL
      AND (${mailboxId ?? null}::uuid IS NULL OR mailbox_id = ${mailboxId ?? null}::uuid)
    ORDER BY queued_at, mailbox_id LIMIT 500
  `;
  let failed = 0;
  for (const work of pending) {
    if (stopped()) break;
    try {
      await publish(work);
      await sql`
        UPDATE mail.hydration_work SET published_at = clock_timestamp()
        WHERE mailbox_id = ${work.mailbox_id}::uuid AND job_id = ${work.job_id}::uuid
      `;
    } catch {
      failed += 1;
    }
  }
  if (failed > 0) log.warn("Mail hydration generation publication failed; retrying", { mailboxes: failed });
};

export const recordHydrationBatchTime = async (mailboxId: string, batchMs: number): Promise<void> => {
  await sql`
    UPDATE mail.hydration_work SET batch_ms = ${Math.max(0, Math.round(batchMs))}, batch_finished_at = clock_timestamp()
    WHERE mailbox_id = ${mailboxId}::uuid
  `;
};

export const recordHydrationLeaseWait = async (work: MailboxHydrationWork): Promise<void> => {
  await sql`
    UPDATE mail.hydration_work SET
      queue_wait_ms = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (started_at - queued_at)) * 1000))::bigint,
      lease_wait_ms = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (clock_timestamp() - started_at)) * 1000))::bigint
    WHERE mailbox_id = ${work.mailbox_id}::uuid AND job_id = ${work.job_id}::uuid
  `;
};
