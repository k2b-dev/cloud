import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import {
  BLOB_CHUNK_SIZE as DEFAULT_CHUNK_SIZE,
  type MailObject,
  mailWriteBucket,
  objectFile,
  readableMailObject,
  retentionDays,
  storeObjectBlob,
  unavailableMailStorage,
} from "./blob-objects";
import { sha256Text } from "./canonical";
import type { StoredFiles } from "./compact-source";

export type StoredBlob = {
  id: string;
  contentHash: string;
  byteLength: number;
  chunkSize: number;
  chunkCount: number;
  object?: MailObject;
};

type StoredBlobRow = {
  id: string;
  content_hash: string;
  byte_length: string | number;
  chunk_size: number;
  chunk_count: number;
  object_id: string | null;
  object_bucket: string | null;
  copy_error: string | null;
};

const storedBlob = (blob: StoredBlobRow): StoredBlob => ({
  id: blob.id,
  contentHash: blob.content_hash,
  byteLength: Number(blob.byte_length),
  chunkSize: blob.chunk_size,
  chunkCount: blob.chunk_count,
  object: readableMailObject(blob),
});

export const getStoredBlob = async (blobId: string): Promise<StoredBlob> => {
  const [blob] = await sql<StoredBlobRow[]>`
    SELECT id, content_hash, byte_length, chunk_size, chunk_count, object_id, object_bucket, copy_error
    FROM mail.message_part_blobs
    WHERE id = ${blobId}::uuid AND complete = true
  `;
  if (!blob) throw Object.assign(new Error("Stored mail blob is unavailable"), { code: "MAIL_BLOB_MISSING" });
  return storedBlob(blob);
};

/** Names the blob of an attachment while its bytes are not here yet. It is not a hash, so no content has this name. */
export const PENDING_ATTACHMENT_NAME = "mail:attachment-not-loaded".padEnd(64, "-");

/**
 * The one blob that every attachment without its bytes names until they are loaded. It never becomes
 * complete, so nothing that reads blobs takes it for a file. Its date keeps `deleteAbandonedBlobUploads`,
 * also of an earlier version, from deleting it as an abandoned upload.
 */
export const pendingAttachmentBlob = async (): Promise<string> => {
  const find = () => sql<{ id: string }[]>`
    SELECT id FROM mail.message_part_blobs WHERE content_hash = ${PENDING_ATTACHMENT_NAME} AND complete = false
  `;
  const [found] = await find();
  if (found) return found.id;
  await sql`
    INSERT INTO mail.message_part_blobs (content_hash, byte_length, chunk_size, chunk_count, complete, created_at, database_copy)
    VALUES (${PENDING_ATTACHMENT_NAME}, 0, ${DEFAULT_CHUNK_SIZE}, 0, false, 'infinity', false)
    ON CONFLICT (content_hash) DO NOTHING
  `;
  const [created] = await find();
  if (!created) throw new Error("Pending attachment blob is missing");
  return created.id;
};

/**
 * The readable attachments of one message by content. It never finds the file of another message, whatever hash is asked for,
 * and leaves out a file that Mail marked as damaged, so nobody begins to read what cannot be completed.
 */
export const messageAttachmentFiles = async (messageId: string): Promise<StoredFiles> => {
  const rows = await sql<StoredBlobRow[]>`
    SELECT id, content_hash, byte_length, chunk_size, chunk_count, object_id, object_bucket, copy_error
    FROM mail.message_part_blobs
    WHERE id IN (SELECT blob_id FROM mail.attachments WHERE message_id = ${messageId}::uuid) AND complete = true
      AND NOT (object_id IS NOT NULL AND copy_error IS NOT DISTINCT FROM 'integrity')
  `;
  return new Map(
    rows.map((row) => [
      row.content_hash,
      { size: Number(row.byte_length), read: () => createBlobReadable(storedBlob(row)) as AsyncIterable<Uint8Array> },
    ]),
  );
};

export const createBlobReadable = (source: string | StoredBlob): Readable =>
  Readable.from(
    (async function* () {
      const blob = typeof source === "string" ? await getStoredBlob(source) : source;
      let byteLength = 0;
      if (blob.object) {
        try {
          for await (const bytes of objectFile(blob.object).stream({ maxBytes: Math.max(1, blob.byteLength) })) {
            byteLength += bytes.byteLength;
            yield Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          }
          if (byteLength !== blob.byteLength) throw unavailableMailStorage();
        } catch {
          throw unavailableMailStorage();
        }
      } else
        for (let position = 0; position < blob.chunkCount; position += 1) {
          const [chunk] = await sql<{ bytes: Uint8Array }[]>`
          SELECT bytes
          FROM mail.message_part_chunks
          WHERE blob_id = ${blob.id}::uuid AND position = ${position}
        `;
          if (!chunk || chunk.bytes.byteLength !== Math.min(blob.chunkSize, blob.byteLength - byteLength))
            throw Object.assign(new Error("Stored mail blob is incomplete"), { code: "MAIL_BLOB_INCOMPLETE" });
          const bytes = Buffer.from(chunk.bytes.buffer, chunk.bytes.byteOffset, chunk.bytes.byteLength);
          byteLength += bytes.length;
          yield bytes;
        }
      if (byteLength !== blob.byteLength) {
        throw Object.assign(new Error("Stored mail blob length does not match its metadata"), { code: "MAIL_BLOB_INCOMPLETE" });
      }
    })(),
    // Read ahead at most one 1 MiB chunk (Readable.from defaults to 16 objects).
    { highWaterMark: 1 },
  );

export const readStoredBlobPrefix = async (
  source: string | StoredBlob,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ blob: StoredBlob; bytes: Uint8Array; truncated: boolean }> => {
  const boundedMaxBytes = Math.min(Math.max(Math.floor(maxBytes), 1), 4 * 1024 * 1024);
  const blob = typeof source === "string" ? await getStoredBlob(source) : source;
  if (blob.byteLength === 0) return { blob, bytes: new Uint8Array(), truncated: false };

  const requiredBytes = Math.min(blob.byteLength, boundedMaxBytes);
  if (blob.object) {
    const bytes = await new Response(objectFile(blob.object).stream({ signal, range: { start: 0, endExclusive: requiredBytes } })).bytes();
    return { blob, bytes, truncated: blob.byteLength > requiredBytes };
  }
  const requiredChunks = Math.ceil(requiredBytes / blob.chunkSize);
  const chunks = await sql<{ position: number; bytes: Uint8Array }[]>`
    SELECT position, bytes
    FROM mail.message_part_chunks
    WHERE blob_id = ${blob.id}::uuid
      AND position >= 0
      AND position < ${requiredChunks}
    ORDER BY position
  `;
  const bytes = new Uint8Array(requiredBytes);
  let offset = 0;
  for (let position = 0; position < requiredChunks; position += 1) {
    const chunk = chunks[position];
    if (!chunk || chunk.position !== position) {
      throw Object.assign(new Error("Stored mail blob is incomplete"), { code: "MAIL_BLOB_INCOMPLETE" });
    }
    const available = Math.min(chunk.bytes.byteLength, requiredBytes - offset);
    bytes.set(chunk.bytes.subarray(0, available), offset);
    offset += available;
  }
  if (offset !== requiredBytes) {
    throw Object.assign(new Error("Stored mail blob is incomplete"), { code: "MAIL_BLOB_INCOMPLETE" });
  }
  return { blob, bytes, truncated: blob.byteLength > requiredBytes };
};

const insertChunk = async (blobId: string, position: number, bytes: Buffer): Promise<void> => {
  await sql`
    INSERT INTO mail.message_part_chunks (blob_id, position, bytes)
    VALUES (${blobId}::uuid, ${position}, ${bytes})
  `;
};

/** A complete blob fitting the existing one-chunk buffer needs no provisional upload or finalization transaction. */
const storeSingleChunk = async (bytes: Buffer, contentHash: string): Promise<StoredBlob> => {
  const id = randomUUID();
  const chunkCount = bytes.length > 0 ? 1 : 0;
  const [blob] = await sql<{ id: string; byte_length: string | number; chunk_size: number; chunk_count: number }[]>`
    WITH blob AS (
      INSERT INTO mail.message_part_blobs (id, content_hash, byte_length, chunk_size, chunk_count, complete, completed_at)
      VALUES (${id}::uuid, ${contentHash}, ${bytes.length}, ${DEFAULT_CHUNK_SIZE}, ${chunkCount}, true, now())
      -- The no-op update returns the existing blob even if another writer committed it after this
      -- statement's snapshot. Updating a non-key column remains compatible with FK KEY SHARE.
      -- This does not protect an unreferenced blob after this statement or from an already-running cleanup.
      ON CONFLICT (content_hash) DO UPDATE SET chunk_size = message_part_blobs.chunk_size
      RETURNING id, byte_length, chunk_size, chunk_count
    ), chunk AS (
      INSERT INTO mail.message_part_chunks (blob_id, position, bytes)
      SELECT id, 0, ${bytes} FROM blob WHERE id = ${id}::uuid AND ${chunkCount} > 0
    )
    SELECT id, byte_length, chunk_size, chunk_count FROM blob
  `;
  if (!blob) throw new Error("Blob insert returned no row");
  return { id: blob.id, contentHash, byteLength: Number(blob.byte_length), chunkSize: blob.chunk_size, chunkCount: blob.chunk_count };
};

export const storeReadableBlob = async (stream: Readable, expectedSize?: number | null, signal?: AbortSignal): Promise<StoredBlob> => {
  const bucket = mailWriteBucket();
  if (bucket) return storeObjectBlob(bucket, stream, expectedSize != null && expectedSize >= 0 ? expectedSize : undefined, signal);
  let uploadId: string | null = null;
  const writeChunk = async (position: number, bytes: Buffer): Promise<void> => {
    if (uploadId === null) {
      const [created] = await sql<{ id: string }[]>`
        INSERT INTO mail.message_part_blobs (content_hash, byte_length, chunk_size, chunk_count, complete)
        VALUES (${sha256Text(`pending:${randomUUID()}`)}, 0, ${DEFAULT_CHUNK_SIZE}, 0, false)
        RETURNING id
      `;
      if (!created) throw new Error("Blob allocation failed");
      uploadId = created.id;
    }
    await insertChunk(uploadId, position, bytes);
  };

  const hasher = new Bun.CryptoHasher("sha256");
  let pending = Buffer.allocUnsafe(DEFAULT_CHUNK_SIZE);
  let filled = 0;
  let byteLength = 0;
  let chunkCount = 0;
  try {
    for await (const value of stream) {
      if (typeof value !== "string" && !(value instanceof Uint8Array)) {
        throw new TypeError("Mail blob stream chunks must be strings or bytes");
      }
      const chunk = typeof value === "string" ? Buffer.from(value) : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      hasher.update(chunk);
      byteLength += chunk.length;
      let offset = 0;
      while (offset < chunk.length) {
        // Delay the first write until a second chunk is needed: the buffer stays at 1 MiB,
        // including a source that ends exactly on the storage boundary.
        if (filled === DEFAULT_CHUNK_SIZE) {
          await writeChunk(chunkCount++, pending);
          pending = Buffer.allocUnsafe(DEFAULT_CHUNK_SIZE);
          filled = 0;
        }
        const copied = chunk.copy(pending, filled, offset, Math.min(chunk.length, offset + DEFAULT_CHUNK_SIZE - filled));
        filled += copied;
        offset += copied;
      }
    }
    if (expectedSize != null && expectedSize >= 0 && byteLength !== expectedSize) {
      throw Object.assign(new Error("Stream ended before the advertised byte count"), {
        code: "BLOB_SIZE_MISMATCH",
        expectedSize,
        byteLength,
      });
    }
    const contentHash = hasher.digest("hex");
    if (uploadId === null) return await storeSingleChunk(pending.subarray(0, filled), contentHash);
    if (filled > 0) await writeChunk(chunkCount++, pending.subarray(0, filled));
    const blobId = uploadId;
    try {
      const finalized = await sql.begin(async (tx) => {
        const [temporary] = await tx<{ id: string }[]>`
          SELECT id FROM mail.message_part_blobs WHERE id = ${blobId}::uuid AND complete = false FOR UPDATE
        `;
        if (!temporary) throw new Error("Blob upload claim was lost");
        const [existing] = await tx<{ id: string; byte_length: string | number; chunk_size: number; chunk_count: number }[]>`
          SELECT id, byte_length, chunk_size, chunk_count
          FROM mail.message_part_blobs
          WHERE content_hash = ${contentHash} AND complete = true
          LIMIT 1
        `;
        if (existing) {
          await tx`DELETE FROM mail.message_part_blobs WHERE id = ${blobId}::uuid`;
          return {
            id: existing.id,
            contentHash,
            byteLength: Number(existing.byte_length),
            chunkSize: existing.chunk_size,
            chunkCount: existing.chunk_count,
          };
        }
        const [row] = await tx<{ id: string }[]>`
          UPDATE mail.message_part_blobs
          SET
            content_hash = ${contentHash},
            byte_length = ${byteLength},
            chunk_count = ${chunkCount},
            complete = true,
            completed_at = now()
          WHERE id = ${blobId}::uuid
          RETURNING id
        `;
        if (!row) throw new Error("Blob finalization returned no row");
        return { id: row.id, contentHash, byteLength, chunkSize: DEFAULT_CHUNK_SIZE, chunkCount };
      });
      return finalized;
    } catch (error) {
      if (!error || typeof error !== "object" || !("code" in error) || error.code !== "23505") throw error;
      const [existing] = await sql<{ id: string; byte_length: string | number; chunk_size: number; chunk_count: number }[]>`
        SELECT id, byte_length, chunk_size, chunk_count
        FROM mail.message_part_blobs
        WHERE content_hash = ${contentHash} AND complete = true
        LIMIT 1
      `;
      if (!existing) throw error;
      await sql`DELETE FROM mail.message_part_blobs WHERE id = ${blobId}::uuid AND complete = false`;
      return {
        id: existing.id,
        contentHash,
        byteLength: Number(existing.byte_length),
        chunkSize: existing.chunk_size,
        chunkCount: existing.chunk_count,
      };
    }
  } catch (error) {
    if (uploadId !== null)
      await sql`DELETE FROM mail.message_part_blobs WHERE id = ${uploadId}::uuid AND complete = false`.catch(() => undefined);
    stream.destroy();
    throw error;
  }
};

export const deleteAbandonedBlobUploads = async (olderThanMinutes = 30): Promise<number> => {
  const boundedMinutes = Math.min(Math.max(Math.floor(olderThanMinutes), 5), 24 * 60);
  const result = await sql`
    DELETE FROM mail.message_part_blobs
    WHERE complete = false
      AND created_at < now() - (${boundedMinutes}::text || ' minutes')::interval
      AND NOT EXISTS (
        SELECT 1
        FROM mail.draft_attachment_uploads upload
        WHERE upload.blob_id = message_part_blobs.id
          AND upload.state IN ('uploading', 'uploaded')
      )
  `;
  return result.count;
};

export const deleteOrphanedBlobs = async (olderThanMinutes = 60): Promise<number> => {
  const boundedMinutes = Math.min(Math.max(Math.floor(olderThanMinutes), 5), 24 * 60);
  const days = await retentionDays();
  const [result] = await sql<{ removed: number }[]>`
    WITH unused AS (
    SELECT blob.id FROM mail.message_part_blobs blob
    WHERE blob.complete = true
      AND (blob.copy_claim IS NULL OR blob.copy_after <= now())
      AND NOT EXISTS (SELECT 1 FROM mail.mailbox_logo_versions logo WHERE logo.blob_id = blob.id)
      AND blob.completed_at < now() - (${boundedMinutes}::text || ' minutes')::interval
      AND NOT EXISTS (
        SELECT 1 FROM mail.message_parts part WHERE part.blob_id = blob.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM mail.message_contents message WHERE message.source_blob_id = blob.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM mail.attachments attachment WHERE attachment.blob_id = blob.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM mail.outbox_submissions outbox WHERE outbox.mime_blob_id = blob.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM mail.draft_attachments draft_attachment WHERE draft_attachment.blob_id = blob.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM mail.draft_recovery_attachments recovery_attachment WHERE recovery_attachment.blob_id = blob.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM mail.draft_provider_snapshots snapshot WHERE snapshot.mime_blob_id = blob.id
      )
      AND NOT EXISTS (
        SELECT 1
        FROM mail.draft_attachment_uploads upload
        WHERE upload.blob_id = blob.id
          AND upload.state <> 'cancelled'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM mail.attachment_links link
        WHERE link.blob_id = blob.id
          AND link.revoked_at IS NULL
          AND (link.expires_at IS NULL OR link.expires_at > now())
      )
      ORDER BY blob.completed_at,blob.id
      LIMIT 500 FOR UPDATE OF blob SKIP LOCKED
    ), retired AS (
      DELETE FROM mail.message_part_blobs blob USING unused
      WHERE blob.id=unused.id RETURNING blob.object_id,blob.object_bucket
    ), queued AS (
      INSERT INTO mail.object_cleanup (object_id,bucket_id,retired_at,due_at)
      SELECT object_id,object_bucket,now(),now()+make_interval(days=>${days}::integer)
      FROM retired WHERE object_id IS NOT NULL
    )
    SELECT count(*)::integer AS removed FROM retired
  `;
  return result?.removed ?? 0;
};

export type OpenRange = (range: { start: number; endExclusive: number; signal: AbortSignal }) => ReadableStream<Uint8Array>;

export const createAttachmentStream = (params: {
  blobId: string;
  chunkSize: number;
  chunkCount: number;
  object?: MailObject;
  /** Gives exactly the asked range, or fails. Takes the place of the stored blob. */
  open?: OpenRange;
  total?: number;
  signal?: AbortSignal;
  start: number;
  endExclusive: number;
  /** Runs before each chunk; `last` is true before the final one. */
  assertCurrentAccess?: (last: boolean) => Promise<void>;
}): ReadableStream<Uint8Array> => {
  const firstPosition = Math.floor(params.start / params.chunkSize);
  const lastPosition = params.endExclusive > params.start ? Math.floor((params.endExclusive - 1) / params.chunkSize) : firstPosition - 1;
  let nextPosition = firstPosition;
  let buffered: Array<{ position: number; bytes: Uint8Array }> = [];
  let cancelled = false;
  const abort = new AbortController();
  const signal = params.signal ? AbortSignal.any([params.signal, abort.signal]) : abort.signal;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let pending: Uint8Array = new Uint8Array();
  let object = params.object;
  const stop = () => {
    cancelled = true;
    buffered = [];
    abort.abort();
    void reader?.cancel().catch(() => undefined);
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (cancelled) return;
      if (nextPosition > lastPosition) {
        controller.close();
        return;
      }
      try {
        signal.throwIfAborted();
        await params.assertCurrentAccess?.(nextPosition === lastPosition);
        signal.throwIfAborted();
        // Legacy callers can supply only an ID and chunk counts. Normal downloads
        // already carry the private location from the access-checked metadata read.
        if (!object && !params.open && params.chunkCount === 0) object = (await getStoredBlob(params.blobId)).object;
        const stored = object;
        const open: OpenRange | undefined =
          params.open ??
          (stored &&
            (({ start, endExclusive, signal }) =>
              objectFile(stored).stream({
                range: start === 0 && endExclusive === params.total ? undefined : { start, endExclusive },
                maxBytes: endExclusive - start,
                signal,
              })));
        if (open) {
          const { start, endExclusive } = params;
          reader ??= open({ start, endExclusive, signal }).getReader();
          // Authorize by logical block, independent of how the network fragments it.
          const first = Math.max(start, nextPosition * params.chunkSize);
          const length = Math.min(endExclusive, (nextPosition + 1) * params.chunkSize) - first;
          const bytes = new Uint8Array(length);
          let offset = 0;
          while (offset < length) {
            if (!pending.byteLength) {
              const result = await reader.read();
              if (result.done) throw new Error("Attachment blob is incomplete");
              pending = result.value;
              continue;
            }
            const count = Math.min(length - offset, pending.byteLength);
            bytes.set(pending.subarray(0, count), offset);
            pending = pending.subarray(count);
            offset += count;
          }
          if (nextPosition === lastPosition && (pending.byteLength || !(await reader.read()).done))
            throw new Error("Attachment blob exceeds its recorded length");
          signal.throwIfAborted();
          nextPosition++;
          controller.enqueue(bytes);
          return;
        }
        if (buffered.length === 0) {
          const batchEnd = Math.min(lastPosition, nextPosition + 7);
          buffered = await sql<{ position: number; bytes: Uint8Array }[]>`
          SELECT position, bytes
          FROM mail.message_part_chunks
          WHERE blob_id = ${params.blobId}::uuid
            AND position BETWEEN ${nextPosition} AND ${batchEnd}
          ORDER BY position
        `;
        }
        const chunk = buffered.shift();
        if (!chunk || chunk.position !== nextPosition || chunk.position >= params.chunkCount) {
          controller.error(new Error("Attachment blob is incomplete"));
          return;
        }
        const chunkStart = chunk.position * params.chunkSize;
        const startInChunk = Math.max(0, params.start - chunkStart);
        const endInChunk = Math.min(chunk.bytes.byteLength, params.endExclusive - chunkStart);
        const bytes = chunk.bytes.subarray(startInChunk, endInChunk);
        nextPosition += 1;
        signal.throwIfAborted();
        if (bytes.byteLength !== Math.min(params.endExclusive, chunkStart + params.chunkSize) - Math.max(params.start, chunkStart))
          throw new Error("Attachment blob is incomplete");
        controller.enqueue(bytes);
      } catch (error) {
        stop();
        throw error;
      }
    },
    cancel: stop,
  });
};

export const readAttachmentPrefix = async (blobId: string, byteLength = 16, signal?: AbortSignal): Promise<Uint8Array> => {
  const size = Math.min(Math.max(Math.floor(byteLength), 1), 64);
  const [row] = await sql<
    {
      object_id: string | null;
      object_bucket: string | null;
      copy_error: string | null;
      byte_length: string | number;
      bytes: Uint8Array | null;
    }[]
  >`
    SELECT b.object_id, b.object_bucket,b.copy_error,b.byte_length,substring(c.bytes FROM 1 FOR ${size}) AS bytes
    FROM mail.message_part_blobs b
    LEFT JOIN mail.message_part_chunks c ON b.object_id IS NULL AND c.blob_id = b.id AND c.position=0
    WHERE b.id=${blobId}::uuid AND b.complete
  `;
  if (!row || !Number(row.byte_length)) return new Uint8Array();
  const object = readableMailObject(row);
  if (!object) return row.bytes ?? new Uint8Array();
  return new Response(
    objectFile(object).stream({ range: { start: 0, endExclusive: Math.min(size, Number(row.byte_length)) }, signal }),
  ).bytes();
};
