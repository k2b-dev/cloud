import { randomFillSync, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { ObjectWriteError, parseStorageBucketId, type StorageBucketId, sql, storage } from "@k2b/cloud";
import { coreSettings } from "@k2b/cloud/services";
import { OBJECT_STORAGE_NAME, OBJECT_STORAGE_VERSION } from "./blob-storage-schema";
import type { StoredBlob } from "./message-blobs";

export type MailObject = { id: string; bucket: StorageBucketId };
export type ObjectLocationRow = { object_id: string | null; object_bucket: string | null };
export function mailObject(row: ObjectLocationRow): MailObject | undefined {
  if (row.object_id == null && row.object_bucket == null) return;
  if (!row.object_id || !row.object_bucket) throw new Error("Missing mail object location");
  return { id: row.object_id, bucket: storedBucket(row.object_bucket) };
}

/** An integrity failure quarantines the object until an independent verification succeeds or a verified copy takes its place. */
export function readableMailObject(row: ObjectLocationRow & { copy_error: string | null }) {
  if (row.object_id && row.copy_error === "integrity") throw unavailableMailStorage();
  return mailObject(row);
}

export type ObjectDigest = { contentHash: string; byteLength: number };
export const BLOB_CHUNK_SIZE = 1024 * 1024;
export const DRAFT_OBJECT_PART_BYTES = 8 * BLOB_CHUNK_SIZE;
// This upper bound also covers the existing provider-draft import path.
export const MAIL_OBJECT_LIMIT = 512 * BLOB_CHUNK_SIZE;

export function storedBucket(value: string) {
  const bucket = parseStorageBucketId(value);
  if (!bucket) throw new Error("Mail storage bucket is invalid");
  return bucket;
}

export const objectFile = ({ bucket, id }: MailObject) => storage.bucket(bucket).file(`blobs/${id}`);

// Each installation has one Mail database. Start with its committed target. A
// stale writer is fenced in SQL at activation and cannot silently store new bytes.
let writeBucket: StorageBucketId | null = null;
export const mailWriteBucket = () => writeBucket;
export async function loadMailWriteBucket() {
  const [row] = await sql<{ bucket: string }[]>`
    SELECT details ->> 'bucket' AS bucket FROM mail.schema_migrations
    WHERE version = ${OBJECT_STORAGE_VERSION} AND name = ${OBJECT_STORAGE_NAME}
  `;
  writeBucket = row ? storedBucket(row.bucket) : null;
  return writeBucket;
}

/** Unpublished writes have the same lifetime as an abandoned draft upload. */
export async function reserveObject(db: typeof sql, bucket: StorageBucketId): Promise<MailObject> {
  const id = randomUUID();
  await db`INSERT INTO mail.object_cleanup (object_id, bucket_id, due_at)
    VALUES (${id}::uuid, ${bucket}, now() + interval '24 hours')`;
  return { id, bucket };
}

export const MAIL_STORAGE_UNAVAILABLE = "MAIL_STORAGE_UNAVAILABLE";
export const unavailableMailStorage = () =>
  Object.assign(new Error("Mail file storage is unavailable. Try again later."), { code: MAIL_STORAGE_UNAVAILABLE });

const MAIL_BLOB_INCOMPLETE = "MAIL_BLOB_INCOMPLETE";
const mismatch = () => Object.assign(new Error("Mail file size or checksum mismatch"), { code: MAIL_BLOB_INCOMPLETE });

/** ETags can name a multipart result. Only a read of the complete file proves its bytes. */
export async function verifyMailObject(
  object: MailObject,
  expected: { byteLength: number; contentHash?: string },
  signal?: AbortSignal,
): Promise<ObjectDigest> {
  const hasher = new Bun.CryptoHasher("sha256");
  let byteLength = 0;
  const file = objectFile(object);
  try {
    for await (const bytes of file.stream({ maxBytes: Math.max(expected.byteLength, 1), signal })) {
      hasher.update(bytes);
      byteLength += bytes.byteLength;
    }
  } catch (error) {
    signal?.throwIfAborted();
    // An oversized object can fail the byte budget before the digest is ready. A lower
    // installation limit alone is a storage error, so confirm the size before quarantining it.
    if (error instanceof RangeError && (await file.size) !== expected.byteLength) throw mismatch();
    if (error instanceof Error && "code" in error && error.code === "NoSuchKey") throw mismatch();
    throw error;
  }
  const contentHash = hasher.digest("hex");
  if (byteLength !== expected.byteLength || (expected.contentHash && contentHash !== expected.contentHash)) throw mismatch();
  return { contentHash, byteLength };
}

/** Stage a private, immutable object without holding a SQL connection while streaming. */
export async function writeMailObject(
  object: MailObject,
  source: Readable,
  expected?: { byteLength?: number | null; contentHash?: string },
  signal?: AbortSignal,
  onRead?: (byteLength: number) => void,
): Promise<ObjectDigest> {
  const hash = new Bun.CryptoHasher("sha256");
  let byteLength = 0;
  const reader = source[Symbol.asyncIterator]();
  let digest: ObjectDigest | undefined;
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const { done, value } = await reader.next();
        if (done) {
          if (expected?.byteLength != null && expected.byteLength !== byteLength)
            throw Object.assign(new Error("Stream length differs from its declared size"), { code: "BLOB_SIZE_MISMATCH" });
          const contentHash = hash.digest("hex");
          if (expected?.contentHash && expected.contentHash !== contentHash) throw mismatch();
          digest = { byteLength, contentHash };
          controller.close();
          return;
        }
        if (typeof value !== "string" && !(value instanceof Uint8Array)) throw new TypeError("Expected bytes or text");
        const bytes = typeof value === "string" ? Buffer.from(value) : value;
        byteLength += bytes.byteLength;
        onRead?.(byteLength);
        hash.update(bytes);
        controller.enqueue(bytes);
      },
      cancel() {
        source.destroy();
      },
    },
    { highWaterMark: 0 },
  );
  try {
    const file = objectFile(object);
    try {
      await file.write(stream, { type: "application/octet-stream", signal });
    } catch (error) {
      // Only a lost reply after reading the complete input can mean the object exists.
      if (!digest || signal?.aborted || !(await file.exists())) throw error;
    }
    if (!digest) throw mismatch();
    return await verifyMailObject(object, digest, signal);
  } finally {
    source.destroy();
  }
}

/** The queue row is the right to publish this unique key. A lost lease cannot be reclaimed by a writer. */
export async function claimObject(db: typeof sql, object: MailObject) {
  const [owned] = await db`DELETE FROM mail.object_cleanup
    WHERE object_id = ${object.id}::uuid AND bucket_id = ${object.bucket} AND lease_id IS NULL AND retired_at IS NULL AND attempts=0 AND due_at>now()
    RETURNING object_id`;
  if (!owned) throw new Error("Mail object reservation expired");
}

type PublishedRow = { id: string; object_bucket: string; object_id: string; chunk_size: number; chunk_count: number };

/**
 * Puts a verified copy in the place of an object that Mail marked as damaged. The row no longer has the claim of a check
 * that is still reading the old object, so its late result cannot reach the new one. The old object stays for the
 * usual time, for everyone who is reading it. The caller holds the lock of the row.
 */
async function replaceDamagedObject(db: typeof sql, object: MailObject, digest: ObjectDigest) {
  const [damaged] = await db<{ id: string; object_bucket: string; object_id: string }[]>`
    SELECT id, object_bucket, object_id FROM mail.message_part_blobs
    WHERE content_hash = ${digest.contentHash} AND byte_length = ${digest.byteLength} AND complete
      AND object_id IS NOT NULL AND copy_error = 'integrity'
  `;
  if (!damaged) return;
  const days = await retentionDays(db);
  await db`INSERT INTO mail.object_cleanup (object_id, bucket_id, retired_at, due_at)
    VALUES (${damaged.object_id}::uuid, ${damaged.object_bucket}, now(), now() + make_interval(days => ${days}::integer))`;
  const [row] = await db<PublishedRow[]>`
    UPDATE mail.message_part_blobs
    SET object_bucket = ${object.bucket}, object_id = ${object.id}::uuid, object_verified_at = now(), completed_at = now(),
      copy_after = NULL, copy_claim = NULL, copy_error = NULL
    WHERE id = ${damaged.id}::uuid
    RETURNING id, object_bucket, object_id, chunk_size, chunk_count
  `;
  return row;
}

/**
 * Deduplicate by the existing content hash. Preserve the ID, including on an upgrade from database-only bytes.
 * `object` was written and read back in full, and `digest` names what was read. Needs a transaction.
 */
export async function publishMailObject(db: typeof sql, object: MailObject, digest: ObjectDigest): Promise<StoredBlob> {
  const [published] = await db<PublishedRow[]>`
    INSERT INTO mail.message_part_blobs AS blob
      (content_hash, byte_length, chunk_size, chunk_count, complete, completed_at, database_copy, object_bucket, object_id, object_verified_at)
    VALUES (${digest.contentHash}, ${digest.byteLength}, ${BLOB_CHUNK_SIZE}, 0, true, now(), false, ${object.bucket}, ${object.id}::uuid, now())
    ON CONFLICT (content_hash) DO UPDATE SET
      object_bucket = COALESCE(blob.object_bucket, EXCLUDED.object_bucket),
      object_id = COALESCE(blob.object_id, EXCLUDED.object_id),
      object_verified_at = COALESCE(blob.object_verified_at, EXCLUDED.object_verified_at),
      completed_at = now(),
      copy_after = CASE WHEN blob.object_id IS NOT NULL THEN blob.copy_after END,
      copy_claim = CASE WHEN blob.object_id IS NOT NULL THEN blob.copy_claim END,
      copy_error = CASE WHEN blob.object_id IS NOT NULL THEN blob.copy_error END
    WHERE blob.complete AND blob.byte_length = EXCLUDED.byte_length
      AND (blob.object_id IS NULL OR blob.copy_error IS DISTINCT FROM 'integrity')
    RETURNING id, object_bucket, object_id, chunk_size, chunk_count
  `;
  // A verified duplicate cannot vouch for a different key, so an object without the mark stays. A row that the
  // statement above left alone is locked by it all the same.
  const row = published ?? (await replaceDamagedObject(db, object, digest));
  // The same hash with another length: waiting for the storage would not change that.
  if (!row) throw mismatch();
  if (row.object_id === object.id) await claimObject(db, object);
  return {
    id: row.id,
    ...digest,
    chunkSize: row.chunk_size,
    chunkCount: row.chunk_count,
    object: { id: row.object_id, bucket: storedBucket(row.object_bucket) },
  };
}

const SMALL_FILE_BYTES = 64;

const errorCode = (error: unknown) => (error && typeof error === "object" && "code" in error ? error.code : null);

/**
 * Whether the storage answers and only this file is the problem. Most answers do not say so: a full bucket refuses
 * every file that is larger than the space left (Garage answers 403, like for a wrong key). So another file of the
 * same size has to tell. An overloaded storage answers too, but takes the same file later.
 */
async function onlyThisFileFails(error: unknown, bucket: StorageBucketId, byteLength: number, signal?: AbortSignal) {
  if (errorCode(error) === MAIL_BLOB_INCOMPLETE) return takesOtherFile(bucket, byteLength, signal);
  if (!(error instanceof ObjectWriteError)) return false;
  // "Too large" is about the file itself, and every file of its size gets the same answer. So a small one has to tell.
  if (error.code === "storage_write_too_large") return takesOtherFile(bucket, SMALL_FILE_BYTES, signal);
  if (error.code !== "storage_write_failed" || !(error.cause instanceof Error)) return false;
  const status = "status" in error.cause ? Number(error.cause.status) : 0;
  if (status < 400 || status >= 500 || status === 408 || status === 429) return false;
  const tooLarge = status === 413 || ("s3Code" in error.cause && error.cause.s3Code === "EntityTooLarge");
  return takesOtherFile(bucket, tooLarge ? SMALL_FILE_BYTES : byteLength, signal);
}

/** Stores and reads back a file of random bytes, and removes it at once: space may be what is missing. */
async function takesOtherFile(bucket: StorageBucketId, byteLength: number, signal?: AbortSignal) {
  function* randomBytes() {
    for (let left = byteLength; left > 0; left -= BLOB_CHUNK_SIZE) yield randomFillSync(Buffer.alloc(Math.min(left, BLOB_CHUNK_SIZE)));
  }
  try {
    const object = await reserveObject(sql, bucket);
    await writeMailObject(object, Readable.from(randomBytes(), { highWaterMark: 1 }), { byteLength }, signal);
    await objectFile(object).delete();
    await sql`DELETE FROM mail.object_cleanup WHERE object_id = ${object.id}::uuid`;
    return true;
  } catch {
    return false;
  }
}

export async function storeObjectBlob(bucket: StorageBucketId, stream: Readable, expectedSize?: number | null, signal?: AbortSignal) {
  try {
    const object = await reserveObject(sql, bucket);
    let sent = 0;
    const digest = await writeMailObject(object, stream, { byteLength: expectedSize }, signal, (byteLength) => {
      sent = byteLength;
    }).catch(async (error: unknown) => {
      // Source failures belong to the provider or parser. Do not spend a message's
      // retry budget on a storage outage or expose signed transport diagnostics.
      if (stream.errored) throw stream.errored;
      if (errorCode(error) === "BLOB_SIZE_MISMATCH") throw error;
      if (await onlyThisFileFails(error, bucket, sent, signal))
        throw Object.assign(new Error("The storage does not keep this mail file"), { code: "MAIL_FILE_NOT_STORED" });
      throw unavailableMailStorage();
    });
    if (signal?.aborted) throw unavailableMailStorage();
    return await sql.begin((tx) => publishMailObject(tx, object, digest));
  } finally {
    stream.destroy();
  }
}

export async function retentionDays(db?: typeof sql) {
  const days = await coreSettings.get<number>("storage.deleted_object_retention_days", db);
  if (!Number.isSafeInteger(days) || days < 1) throw new Error("Invalid object retention period");
  return days;
}

/** A claim closes publication permanently. Expired claims can only be used to retry deletion. */
export async function collectMailObjects(signal?: AbortSignal) {
  let removed = 0;
  let failed = 0;
  // Share the hourly upload sweep's batch budget. Release SQL before touching the network.
  for (let i = 0; i < 500; i++) {
    signal?.throwIfAborted();
    const lease = randomUUID();
    const [row] = await sql<{ object_id: string; bucket_id: string; upload_id: string | null }[]>`
      WITH due AS (
        SELECT q.object_id FROM mail.object_cleanup q
        WHERE q.due_at<=now()
          AND NOT EXISTS (SELECT 1 FROM mail.message_part_blobs b WHERE b.object_id=q.object_id)
          AND NOT EXISTS (SELECT 1 FROM mail.draft_attachment_uploads u WHERE u.object_id=q.object_id AND u.state IN ('uploading','uploaded'))
        ORDER BY q.due_at,q.object_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED
      )
      UPDATE mail.object_cleanup q SET lease_id=${lease}::uuid,attempts=attempts+1,due_at=now()+interval '1 hour'
      FROM due WHERE q.object_id=due.object_id RETURNING q.object_id,q.bucket_id,q.upload_id
    `;
    if (!row) break;
    let step = "bucket";
    try {
      const file = objectFile({ id: row.object_id, bucket: storedBucket(row.bucket_id) });
      step = "abort";
      if (row.upload_id && (await file.upload.abort(row.upload_id)) === "unknown") throw new Error("Unconfirmed abort");
      step = "delete";
      await file.delete();
    } catch {
      await sql`UPDATE mail.object_cleanup SET last_error=${step},lease_id=NULL,
          due_at=now()+make_interval(hours=>least(24,1<<least(5,attempts-1)))
        WHERE object_id=${row.object_id}::uuid AND lease_id=${lease}::uuid`;
      failed++;
      // A broken bucket must not consume the full job with failing network calls.
      break;
    }
    await sql`DELETE FROM mail.object_cleanup WHERE object_id=${row.object_id}::uuid AND lease_id=${lease}::uuid`;
    removed++;
  }
  return { removed, failed };
}
