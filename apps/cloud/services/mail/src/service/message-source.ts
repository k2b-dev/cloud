import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { BLOB_CHUNK_SIZE, type MailObject } from "./blob-objects";
import { MESSAGE_SOURCE_UNBUILDABLE, putTogether, readCompactHead } from "./compact-source";
import { createBlobReadable, getStoredBlob, messageAttachmentFiles, type OpenRange, readStoredBlobPrefix } from "./message-blobs";

/** The original of a message, byte for byte, whichever form Mail stores. */
export type MessageSource = {
  /** Names the stored form. Another id means that other bytes took its place. */
  id: string;
  byteLength: number;
  contentHash: string;
  /** False when a compact form names a file that is gone. A damaged file shows only when it is read. */
  buildable: boolean;
  /** What `createAttachmentStream` needs to send the original or a range of it. */
  chunkSize: number;
  chunkCount: number;
  object?: MailObject;
  open?: OpenRange;
  /** Reads the beginning. With `headers`, it may stop after the first blank line. */
  prefix: (maxBytes: number, headers?: boolean) => Promise<{ bytes: Uint8Array; truncated: boolean }>;
  /** Reads everything. The stream fails at the latest at its end when the bytes are not the original. */
  read: () => Readable;
};

/** Holds the head of nearly every form. A download opens its source before every block and must not read a whole piece then. */
const FIRST_BYTES = 64 * 1024;

/** The id that {@link MessageSource} has for a message with these columns. The complete original counts while it exists. */
export const messageSourceId = (row: {
  source_blob_id: string | null;
  source_hash: string | null;
  compact_source: boolean;
}): string | null => row.source_blob_id ?? (row.compact_source ? `compact:${row.source_hash}` : null);

const completeSource = async (blobId: string): Promise<MessageSource> => {
  const blob = await getStoredBlob(blobId);
  return {
    ...blob,
    buildable: true,
    prefix: (maxBytes) => readStoredBlobPrefix(blob, maxBytes),
    read: () => createBlobReadable(blob),
  };
};

/** The first blank line as the header reader of the inspector knows it. */
const hasHeaderEnd = (bytes: Buffer) => bytes.includes("\r\n\r\n") || bytes.includes("\n\n");

const compactSource = async (messageId: string, sourceHash: string | null, first: Uint8Array): Promise<MessageSource> => {
  async function* pieces() {
    yield first;
    for (let position = first.byteLength < FIRST_BYTES ? 1 : 0; ; position += 1) {
      const [piece] = await sql<{ bytes: Uint8Array }[]>`
        SELECT substring(bytes FROM ${position === 0 ? FIRST_BYTES + 1 : 1}::int) AS bytes
        FROM mail.message_compact_sources WHERE message_id = ${messageId}::uuid AND position = ${position}`;
      if (!piece) return;
      yield piece.bytes;
    }
  }
  const head = await readCompactHead(pieces());
  if (head.sha256 !== sourceHash)
    throw Object.assign(new Error("The compact form belongs to another original"), { code: MESSAGE_SOURCE_UNBUILDABLE });
  const files = head.parts.length > 0 ? await messageAttachmentFiles(messageId) : new Map<string, never>();
  const build = (signal?: AbortSignal) => putTogether(pieces(), files, signal);
  return {
    id: `compact:${sourceHash}`,
    byteLength: head.length,
    contentHash: head.sha256,
    buildable: head.parts.every((part) => files.get(part.sha256)?.size === part.size),
    chunkSize: BLOB_CHUNK_SIZE,
    chunkCount: Math.ceil(head.length / BLOB_CHUNK_SIZE),
    open: ({ start, endExclusive, signal }) => {
      const bytes = range(build(signal), start, endExclusive, head.length);
      return new ReadableStream(
        {
          async pull(controller) {
            const next = await bytes.next();
            if (next.done) controller.close();
            else controller.enqueue(next.value);
          },
          async cancel() {
            await bytes.return(undefined);
          },
        },
        { highWaterMark: 0 },
      );
    },
    prefix: async (maxBytes, headers) => {
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const chunk of range(build(), 0, Math.min(maxBytes, head.length), head.length)) {
        chunks.push(chunk);
        length += chunk.byteLength;
        // Most header blocks end in the first chunk. Then no attachment is read.
        if (headers && hasHeaderEnd(Buffer.concat(chunks))) break;
      }
      return { bytes: Buffer.concat(chunks), truncated: length < head.length };
    },
    read: () => Readable.from(build(), { highWaterMark: 1 }),
  };
};

/**
 * One range of the original. A range that reaches the end builds the whole message, because only that proves its last
 * bytes. A download that goes on after a break can therefore never complete a wrong file.
 */
async function* range(original: AsyncGenerator<Uint8Array>, start: number, endExclusive: number, total: number) {
  let position = 0;
  for await (const chunk of original) {
    const from = Math.max(0, start - position);
    const to = Math.min(chunk.byteLength, endExclusive - position);
    position += chunk.byteLength;
    if (to > from) yield chunk.subarray(from, to);
    if (position >= endExclusive && endExclusive < total) return;
  }
}

/**
 * The one way to the original of a message. The caller has checked that the message may be read. While both forms exist, the
 * complete original counts: it needs nothing else, and the previous release writes only that one.
 *
 * Returns `null` when Mail never stored an original, and throws when it cannot read the one it has. An error with the code
 * `MESSAGE_SOURCE_UNBUILDABLE` does not pass by itself.
 */
export const openMessageSourceBytes = async (messageId: string): Promise<MessageSource | null> => {
  const [message] = await sql<{ source_blob_id: string | null; source_hash: string | null; first: Uint8Array | null }[]>`
    SELECT mc.source_blob_id, mc.source_hash, substring(compact.bytes FROM 1 FOR ${FIRST_BYTES}::int) AS first
    FROM mail.message_contents mc
    LEFT JOIN mail.message_compact_sources compact
      ON mc.source_blob_id IS NULL AND compact.message_id = mc.id AND compact.position = 0
    WHERE mc.id = ${messageId}::uuid
  `;
  if (message?.source_blob_id) return completeSource(message.source_blob_id);
  return message?.first ? compactSource(messageId, message.source_hash, message.first) : null;
};
