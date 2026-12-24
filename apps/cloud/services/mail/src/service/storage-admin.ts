import { sql } from "@k2b/cloud";
import { audit } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";
import { isCurrentPlatformAdmin } from "./access";
import { auditActorFromRequest, type MailRequestContext } from "./auth";
import { activateMailObjects, mailStorageLimits, probeMailBucket } from "./blob-activation";
import { loadMailWriteBucket, retentionDays } from "./blob-objects";
import { controlMailTransfer } from "./blob-transfer";

export const objectOperation = z.union([
  z.object({ operation: z.enum(["check", "copy", "verify", "pause", "resume"]) }).strict(),
  z.object({ operation: z.literal("activate"), bucket: z.string().min(1).max(36), writersDrained: z.literal(true) }).strict(),
]);

type Inventory = {
  totalFiles: number;
  databaseOnly: number;
  both: number;
  objectsOnly: number;
  objectBytes: number;
  databasePayloadBytes: number;
  databaseBlocksBytes: number;
  pendingUploads: number;
  pendingLogos: number;
  logoCopies: number;
  copyErrors: number;
  integrityErrors: number;
  cleanupPending: number;
  cleanupFailed: number;
  syncHistoryBytes: number;
  syncIndexBytes: number;
  syncActive: number;
  syncOverdue: number;
  run: {
    operation: "copy" | "verify";
    state: "running" | "paused" | "failed" | "complete";
    startedAt: string;
    stoppedAt: string | null;
    remaining: number;
  } | null;
};

export type MailObjectReport = Inventory & {
  bucket: string;
  activeBucket: string | null;
  maxBytes: number;
  requiredBytes: number;
  supported: boolean;
  retentionDays: number;
};

export async function inspectMailObjects(context: MailRequestContext): Promise<Result<MailObjectReport>> {
  if (!(await isCurrentPlatformAdmin(context))) return fail(err.forbidden("Cloud administration access is required"));
  const [inventory] = await sql<{ report: Inventory }[]>`
    WITH logos AS (
      SELECT count(*) FILTER(WHERE blob_id IS NULL) AS pending,count(content) AS copies,
        count(copy_error) AS errors,count(*) FILTER(WHERE copy_error='integrity') AS integrity
      FROM mail.mailbox_logo_versions
    ), objects AS (
      SELECT count(*) FILTER(WHERE complete) AS total,
        count(*) FILTER(WHERE complete AND object_id IS NULL) AS legacy,
        count(*) FILTER(WHERE complete AND database_copy AND object_id IS NOT NULL) AS both,
        count(*) FILTER(WHERE complete AND NOT database_copy) AS external,
        coalesce(sum(byte_length) FILTER(WHERE complete AND object_id IS NOT NULL),0) AS object_bytes,
        coalesce(sum(byte_length) FILTER(WHERE complete AND database_copy),0) AS db_bytes,
        count(*) FILTER(WHERE NOT complete AND database_copy) AS unfinished,
        count(copy_error) AS errors,count(*) FILTER(WHERE copy_error='integrity') AS integrity
      FROM mail.message_part_blobs
    )
    SELECT jsonb_build_object(
      'totalFiles',objects.total,'databaseOnly',objects.legacy,'both',objects.both,'objectsOnly',objects.external,
      'objectBytes',objects.object_bytes,'databasePayloadBytes',objects.db_bytes,
      'databaseBlocksBytes',pg_total_relation_size('mail.message_part_chunks'),
      'pendingUploads',objects.unfinished,'pendingLogos',logos.pending,'logoCopies',logos.copies,
      'copyErrors',objects.errors+logos.errors,'integrityErrors',objects.integrity+logos.integrity,
      'cleanupPending',(SELECT count(*) FROM mail.object_cleanup),'cleanupFailed',(SELECT count(*) FROM mail.object_cleanup WHERE last_error IS NOT NULL),
      'syncHistoryBytes',pg_total_relation_size('mail.sync_runs'),'syncIndexBytes',pg_indexes_size('mail.sync_runs'),
      'syncActive',(SELECT count(*) FROM mail.sync_activity WHERE state='running'),
      'syncOverdue',(SELECT count(*) FROM mail.sync_runs WHERE
        (state='completed' AND coalesce(finished_at,started_at)<now()-interval '3 days') OR
        (state NOT IN ('running','completed') AND coalesce(finished_at,started_at)<now()-interval '30 days')),
      'run',(SELECT jsonb_build_object('operation',operation,'state',state,'startedAt',started_at,'stoppedAt',stopped_at,
        'remaining',objects.legacy+logos.pending+objects.unfinished+
          CASE WHEN operation='verify' THEN (SELECT count(*) FROM mail.message_part_blobs WHERE object_verified_at<job.started_at) ELSE 0 END)
        FROM mail.object_transfer job)
    ) AS report FROM objects,logos`;
  if (!inventory) return fail(err.internal("Mail storage inventory failed"));
  return ok({
    ...inventory.report,
    ...(await mailStorageLimits()),
    activeBucket: await loadMailWriteBucket(),
    retentionDays: await retentionDays(),
  });
}

export async function manageMailObjects(
  context: MailRequestContext,
  input: z.infer<typeof objectOperation>,
): Promise<Result<MailObjectReport>> {
  if (!(await isCurrentPlatformAdmin(context))) return fail(err.forbidden("Cloud administration access is required"));
  try {
    if (input.operation === "check" || input.operation === "activate") {
      const limits = await mailStorageLimits();
      if (input.operation === "activate" && (limits.bucket !== input.bucket || !limits.supported))
        return fail(err.conflict("Confirm the configured Mail bucket and raise the object limit before activation"));
      await probeMailBucket(limits.bucket, context.signal);
      if (input.operation === "activate") {
        if (!(await isCurrentPlatformAdmin(context))) return fail(err.forbidden("Cloud administration access is required"));
        await activateMailObjects(limits.bucket, context.signal);
      }
    } else if (!(await controlMailTransfer(input.operation))) {
      return fail(err.conflict("Check the active Mail bucket, current transfer and outstanding legacy files before this operation"));
    }
  } catch {
    return fail(err.internal("Mail storage operation failed. Check the bucket, limits and current state before retrying."));
  }
  await audit.record({
    action: `mail.storage.${input.operation}`,
    outcome: "allowed",
    actor: auditActorFromRequest(context),
    target: { type: "application", id: "mail" },
    requestId: context.requestId,
  });
  return inspectMailObjects(context);
}
