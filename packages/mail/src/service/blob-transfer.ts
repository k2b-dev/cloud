import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { type StorageBucketId, sql } from "@k2b/cloud";
import {
  claimObject,
  loadMailWriteBucket,
  MAIL_OBJECT_LIMIT,
  mailObject,
  publishMailObject,
  reserveObject,
  verifyMailObject,
  writeMailObject,
} from "./blob-objects";
import { createBlobReadable } from "./message-blobs";

export type TransferOperation = "copy" | "verify";
type Transfer = { id: string; operation: TransferOperation };
type Claim = {
  id: string;
  content_hash: string;
  byte_length: number | string;
  chunk_size: number;
  chunk_count: number;
  object_id: string | null;
  object_bucket: string | null;
  logo_bytes: Uint8Array | null;
  copy_claim: string;
};

// A run owns only the selection. Each file has an independent, expiring lease.
// Pausing or replacing a run prevents a late commit from publishing the result.
export async function controlMailTransfer(operation: TransferOperation | "pause" | "resume") {
  if (!(await loadMailWriteBucket())) return false;
  if (operation === "pause" || operation === "resume") {
    // Rotate the worker token, keeping the verification cutoff. Resuming must
    // never allow an old request to publish bytes or to fail the resumed run.
    const rows = await sql`UPDATE mail.object_transfer
      SET id=${randomUUID()}::uuid, state=${operation === "pause" ? "paused" : "running"},
        stopped_at=CASE WHEN ${operation === "pause"} THEN now() END
      WHERE ${operation === "pause"} AND state='running' OR ${operation === "resume"} AND state IN ('paused','failed')
      RETURNING id`;
    return rows.length === 1;
  }
  const rows = await sql`INSERT INTO mail.object_transfer AS job (id,operation,state)
    SELECT ${randomUUID()}::uuid,${operation},'running'
    WHERE ${operation === "copy"} OR (
      NOT EXISTS(SELECT 1 FROM mail.message_part_blobs WHERE object_id IS NULL AND (complete OR database_copy))
      AND NOT EXISTS(SELECT 1 FROM mail.mailbox_logo_versions WHERE blob_id IS NULL)
    )
    ON CONFLICT(singleton) DO UPDATE SET id=EXCLUDED.id,operation=EXCLUDED.operation,state='running',
      started_at=EXCLUDED.started_at,stopped_at=NULL WHERE job.state<>'running'
    RETURNING id`;
  return rows.length === 1;
}

const eligible = (job: Transfer) =>
  job.operation === "copy"
    ? sql`b.complete AND b.object_id IS NULL`
    : sql`b.object_id IS NOT NULL AND b.object_verified_at<(SELECT started_at FROM mail.object_transfer WHERE id=${job.id}::uuid)`;

const active = (job: Transfer) => sql`EXISTS(SELECT 1 FROM mail.object_transfer WHERE id=${job.id}::uuid AND state='running')`;

async function nextFile(job: Transfer, budget: number): Promise<Claim | undefined> {
  const token = randomUUID();
  const [blob] = await sql<Claim[]>`
    WITH candidate AS (
      SELECT b.id FROM mail.message_part_blobs b
      WHERE ${active(job)} AND ${eligible(job)} AND (b.copy_after IS NULL OR b.copy_after<=now())
      AND b.byte_length<=${budget}
      ORDER BY ${job.operation === "copy" ? sql`b.copy_after NULLS FIRST` : sql`b.object_verified_at`},b.id
      LIMIT 1 FOR UPDATE OF b SKIP LOCKED
    )
    UPDATE mail.message_part_blobs b SET copy_claim=${token}::uuid,copy_after=now()+interval '15 minutes'
    FROM candidate WHERE b.id=candidate.id
    RETURNING b.id,b.content_hash,b.byte_length,b.chunk_size,b.chunk_count,
      b.object_id,b.object_bucket,b.copy_claim,NULL::bytea AS logo_bytes`;
  if (blob || job.operation !== "copy") return blob;
  const [logo] = await sql<Claim[]>`
    WITH candidate AS (
      SELECT id FROM mail.mailbox_logo_versions
      WHERE ${active(job)} AND blob_id IS NULL AND (copy_after IS NULL OR copy_after<=now()) AND octet_length(content)<=${budget}
      ORDER BY copy_after NULLS FIRST,id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE mail.mailbox_logo_versions l SET copy_claim=${token}::uuid,copy_after=now()+interval '15 minutes'
    FROM candidate WHERE l.id=candidate.id
    RETURNING l.id,l.sha256 AS content_hash,octet_length(l.content) AS byte_length,
      0 AS chunk_size,0 AS chunk_count,NULL::uuid AS object_id,NULL::text AS object_bucket,l.content AS logo_bytes,l.copy_claim`;
  return logo;
}

async function releaseClaim(job: Transfer, file: Claim, failure?: "integrity" | "storage") {
  const table = file.logo_bytes ? sql`mail.mailbox_logo_versions` : sql`mail.message_part_blobs`;
  const claim = sql`id=${file.id}::uuid AND copy_claim=${file.copy_claim}::uuid`;
  if (failure) {
    // Match the lock order used when publishing. A replaced lease or paused run
    // cannot mark the current job as failed or erase an earlier integrity error.
    const failed = await sql.begin(async (tx) => {
      const [current] = await tx`SELECT id FROM mail.object_transfer WHERE id=${job.id}::uuid AND state='running' FOR UPDATE`;
      if (!current) return false;
      const [held] = await tx`UPDATE ${table}
        SET copy_claim=NULL,copy_after=NULL,copy_attempts=copy_attempts+1,
            copy_error=CASE WHEN copy_error='integrity' THEN copy_error ELSE ${failure} END
        WHERE ${claim} AND copy_after>clock_timestamp() RETURNING id`;
      if (!held) return false;
      await tx`UPDATE mail.object_transfer SET state='failed',stopped_at=clock_timestamp() WHERE id=${job.id}::uuid`;
      return true;
    });
    if (failed) return true;
  }
  await sql`UPDATE ${table} SET copy_claim=NULL,copy_after=NULL WHERE ${claim}`;
  return false;
}

async function transferFile(job: Transfer, file: Claim, bucket: StorageBucketId, signal: AbortSignal) {
  const byteLength = Number(file.byte_length);
  const digest = { contentHash: file.content_hash, byteLength };
  const source = mailObject(file);
  const object = source ?? (await reserveObject(sql, bucket));
  if (source) {
    await verifyMailObject(source, digest, signal);
  } else {
    if (!file.logo_bytes) {
      const [layout] = await sql<
        { count: number }[]
      >`SELECT count(*)::int AS count FROM mail.message_part_chunks WHERE blob_id=${file.id}::uuid`;
      if (layout?.count !== file.chunk_count || file.chunk_count !== Math.ceil(byteLength / file.chunk_size))
        throw Object.assign(new Error("Unexpected mail block layout"), { code: "MAIL_BLOB_INCOMPLETE" });
    }
    const input = file.logo_bytes
      ? Readable.from([file.logo_bytes])
      : createBlobReadable({ id: file.id, ...digest, chunkCount: file.chunk_count, chunkSize: file.chunk_size });
    await writeMailObject(object, input, digest, signal);
  }
  signal.throwIfAborted();
  return sql.begin(async (tx) => {
    const [running] = await tx`SELECT 1 FROM mail.object_transfer WHERE id=${job.id}::uuid AND state='running' FOR SHARE`;
    if (!running) return false;
    if (file.logo_bytes) {
      const [current] = await tx`SELECT 1 FROM mail.mailbox_logo_versions WHERE id=${file.id}::uuid
        AND copy_claim=${file.copy_claim}::uuid AND copy_after>clock_timestamp() AND blob_id IS NULL
        AND sha256=${digest.contentHash} AND content=${Buffer.from(file.logo_bytes)} FOR UPDATE`;
      if (!current) return false;
      const blob = await publishMailObject(tx, object, digest);
      await tx`UPDATE mail.mailbox_logo_versions SET blob_id=${blob.id}::uuid,byte_length=${byteLength},
        copy_claim=NULL,copy_after=NULL,copy_error=NULL WHERE id=${file.id}::uuid`;
    } else {
      const [updated] = await tx`UPDATE mail.message_part_blobs SET object_id=${object.id}::uuid,object_bucket=${object.bucket},
        object_verified_at=clock_timestamp(),copy_claim=NULL,copy_after=NULL,copy_error=NULL
        WHERE id=${file.id}::uuid AND complete AND copy_claim=${file.copy_claim}::uuid AND copy_after>clock_timestamp()
          AND object_id IS NOT DISTINCT FROM ${file.object_id}::uuid AND object_bucket IS NOT DISTINCT FROM ${file.object_bucket}::text
          AND content_hash=${digest.contentHash} AND byte_length=${byteLength}
        RETURNING id`;
      if (!updated) return false;
      if (!source) await claimObject(tx, object);
    }
    return true;
  });
}

/** No provider, send, event or indexing calls. A failed file blocks progress until an operator resumes. */
export async function runMailTransferBatch(options: { signal?: AbortSignal; heartbeat?: () => Promise<unknown>; limit?: number } = {}) {
  const [job] = await sql<Transfer[]>`SELECT id,operation FROM mail.object_transfer WHERE state='running'`;
  const result = { files: 0, bytes: 0, failed: false };
  if (!job) return result;
  const bucket = await loadMailWriteBucket();
  if (!bucket) throw new Error("Missing activated Mail bucket");
  // The scheduler checks once per minute. Stop opening files before the next tick.
  // One worker streams one file at a time, at most one import budget or 100 files per pass.
  const deadline = performance.now() + 45000;
  for (let i = 0; i < Math.min(100, options.limit ?? 100) && performance.now() < deadline; i++) {
    options.signal?.throwIfAborted();
    await options.heartbeat?.();
    const file = await nextFile(job, i ? MAIL_OBJECT_LIMIT - result.bytes : Number.MAX_SAFE_INTEGER);
    if (!file) {
      await sql`UPDATE mail.object_transfer SET state='complete',stopped_at=clock_timestamp()
        WHERE id=${job.id}::uuid AND state='running'
          AND NOT EXISTS(SELECT 1 FROM mail.message_part_blobs b WHERE ${eligible(job)})
          AND NOT EXISTS(SELECT 1 FROM mail.message_part_blobs WHERE database_copy AND NOT complete)
          AND NOT EXISTS(SELECT 1 FROM mail.mailbox_logo_versions WHERE blob_id IS NULL)`;
      break;
    }
    try {
      // Stop remote work before the 15 minute lease can be reused.
      const timeout = AbortSignal.timeout(14 * 60 * 1000);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      if (!(await transferFile(job, file, bucket, signal))) {
        await releaseClaim(job, file);
        break;
      }
      result.files++;
      result.bytes += Number(file.byte_length);
      if (result.bytes >= MAIL_OBJECT_LIMIT) break;
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : null;
      const failure = code === "MAIL_BLOB_INCOMPLETE" || code === "BLOB_SIZE_MISMATCH" ? "integrity" : "storage";
      result.failed = await releaseClaim(job, file, options.signal?.aborted ? undefined : failure);
      options.signal?.throwIfAborted();
      break;
    }
  }
  return result;
}
