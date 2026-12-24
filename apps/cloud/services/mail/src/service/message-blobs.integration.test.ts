import { afterEach, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { initializeTestPlatform, suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { createBlobReadable, storeReadableBlob } from "./message-blobs";

const chunkSize = 1024 * 1024;

suiteFor("database", "nats")("Mail blob streaming", () => {
  const blobs: string[] = [];
  afterEach(async () => {
    for (const id of blobs.splice(0)) await sql`DELETE FROM mail.message_part_blobs WHERE id = ${id}::uuid`;
  });

  for (const size of [0, chunkSize, 2 * chunkSize, 2 * chunkSize + 37]) {
    test(`preserves hash, byte length and chunk boundaries for ${size} bytes`, async () => {
      const bytes = Buffer.alloc(size);
      for (let i = 0; i < size; i++) bytes[i] = (i + Math.floor(i / chunkSize)) % 251;
      // Feed tiny chunks, then a chunk larger than the storage chunk, including a partial tail.
      const input = size === 0 ? [] : [bytes.subarray(0, 7), bytes.subarray(7, 64 * 1024), bytes.subarray(64 * 1024)];
      const blob = await storeReadableBlob(Readable.from(input), size);
      blobs.push(blob.id);
      expect(blob).toMatchObject({
        byteLength: size,
        chunkCount: Math.ceil(size / chunkSize),
        contentHash: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
      });
      const chunks = await sql<{ position: number; bytes: Uint8Array }[]>`
        SELECT position, bytes FROM mail.message_part_chunks WHERE blob_id = ${blob.id}::uuid ORDER BY position
      `;
      expect(chunks).toHaveLength(blob.chunkCount);
      for (const [position, chunk] of chunks.entries()) {
        expect(chunk.position).toBe(position);
        expect(Buffer.from(chunk.bytes)).toEqual(bytes.subarray(position * chunkSize, (position + 1) * chunkSize));
      }
      const read = createBlobReadable(blob.id);
      expect(read.readableHighWaterMark).toBe(1);
      const received: Buffer[] = [];
      for await (const value of read) {
        if (!(value instanceof Uint8Array)) throw new TypeError("Expected blob bytes");
        received.push(Buffer.from(value));
      }
      expect(Buffer.concat(received)).toEqual(bytes);
      expect(read.destroyed).toBe(true);
      // Reusing the same content must keep its stored layout, regardless of input stream boundaries.
      const duplicate = await storeReadableBlob(Readable.from(size ? [bytes] : []), size);
      expect(duplicate).toEqual(blob);
    });
  }

  test("one-chunk blobs store metadata and bytes atomically in one statement, including deduplication", async () => {
    const bytes = Buffer.from(`one-chunk-${crypto.randomUUID()}`);
    const meter = await meterSql();
    try {
      let id: string | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const statements = await meter.during(async () => {
          const blob = await storeReadableBlob(Readable.from([bytes]), bytes.length);
          blobs.push(blob.id);
          if (id !== null) expect(blob.id).toBe(id);
          id = blob.id;
        });
        expect(statements, `atomic one-chunk write ${attempt}`).toHaveLength(1);
      }
    } finally {
      await meter.close();
    }
  });

  test("concurrent one-chunk deduplication returns one complete blob and one chunk", async () => {
    const bytes = Buffer.from(`concurrent-${crypto.randomUUID()}`);
    const stored = await Promise.all(Array.from({ length: 10 }, () => storeReadableBlob(Readable.from([bytes]))));
    const ids = [...new Set(stored.map((blob) => blob.id))];
    blobs.push(...ids);
    expect(ids).toHaveLength(1);
    const chunks = await sql<{ bytes: Uint8Array }[]>`SELECT bytes FROM mail.message_part_chunks WHERE blob_id = ${ids[0]}::uuid`;
    expect(chunks).toHaveLength(1);
    expect(Buffer.from(chunks[0]!.bytes)).toEqual(bytes);
  });

  test("deduplication stays compatible with an open foreign-key KEY SHARE lock", async () => {
    const bytes = Buffer.from(`foreign-key-${crypto.randomUUID()}`);
    const blob = await storeReadableBlob(Readable.from([bytes]));
    blobs.push(blob.id);
    const originalUrl = process.env.DATABASE_URL!;
    const limitedUrl = new URL(originalUrl);
    limitedUrl.searchParams.set("lock_timeout", "250ms");
    process.env.DATABASE_URL = limitedUrl.href;
    try {
      await initializeTestPlatform();
      const [limit] = await sql`SHOW lock_timeout`;
      expect(limit?.lock_timeout).toBe("250ms");
      const mailboxId = crypto.randomUUID();
      await sql`INSERT INTO mail.mailboxes (id, short_id, name) VALUES (${mailboxId}::uuid, ${testShortId()}, 'Blob lock test')`;
      const reference = await sql.reserve();
      try {
        await reference`BEGIN`;
        // The FK holds KEY SHARE on the blob until rollback. The second connection must
        // deduplicate while this transaction is still open, without an exclusive tuple lock.
        await reference`INSERT INTO mail.message_contents
          (short_id, mailbox_id, internal_date, size_bytes, content_hash, source_blob_id)
          VALUES (${testShortId()}, ${mailboxId}::uuid, '2026-12-04T00:00:00Z', ${bytes.length}, ${blob.contentHash}, ${blob.id}::uuid)`;
        expect(await storeReadableBlob(Readable.from([bytes]))).toEqual(blob);
      } finally {
        await reference`ROLLBACK`;
        reference.release();
        await sql`DELETE FROM mail.mailboxes WHERE id = ${mailboxId}::uuid`;
      }
    } finally {
      process.env.DATABASE_URL = originalUrl;
      await initializeTestPlatform();
    }
  });

  test("one-chunk storage reuses an existing blob's smaller chunk layout", async () => {
    const bytes = Buffer.alloc(128 * 1024, 57);
    const contentHash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    const id = crypto.randomUUID();
    blobs.push(id);
    await sql`INSERT INTO mail.message_part_blobs
      (id, content_hash, byte_length, chunk_size, chunk_count, complete, completed_at)
      VALUES (${id}::uuid, ${contentHash}, ${bytes.length}, 65536, 2, true, now())`;
    await sql`INSERT INTO mail.message_part_chunks (blob_id, position, bytes)
      VALUES (${id}::uuid, 0, ${bytes.subarray(0, 65536)}), (${id}::uuid, 1, ${bytes.subarray(65536)})`;

    const stored = await storeReadableBlob(Readable.from([bytes]), bytes.length);
    expect(stored).toEqual({ id, contentHash, byteLength: bytes.length, chunkSize: 65536, chunkCount: 2 });
    const received: Buffer[] = [];
    for await (const chunk of createBlobReadable(stored)) received.push(Buffer.from(chunk));
    expect(Buffer.concat(received)).toEqual(bytes);
  });

  test("a failed one-chunk insert never leaves complete metadata without its bytes", async () => {
    const bytes = Buffer.from(crypto.randomUUID());
    const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    await sql`ALTER TABLE mail.message_part_chunks ADD CONSTRAINT blob_atomic_failure CHECK (octet_length(bytes) <> 36)`;
    try {
      await expect(storeReadableBlob(Readable.from([bytes]))).rejects.toMatchObject({ errno: "23514" });
      expect(await sql`SELECT id FROM mail.message_part_blobs WHERE content_hash = ${hash}`).toHaveLength(0);
    } finally {
      await sql`ALTER TABLE mail.message_part_chunks DROP CONSTRAINT blob_atomic_failure`;
    }
  });

  test("source errors destroy the stream and remove its unfinished upload", async () => {
    const error = new Error("broken source");
    const before = await sql<{ id: string }[]>`SELECT id FROM mail.message_part_blobs WHERE complete = false`;
    const source = Readable.from(
      (async function* () {
        yield Buffer.alloc(chunkSize + 1, 23);
        throw error;
      })(),
    );
    await expect(storeReadableBlob(source)).rejects.toBe(error);
    expect(source.destroyed).toBe(true);
    const after = await sql<{ id: string }[]>`SELECT id FROM mail.message_part_blobs WHERE complete = false`;
    expect(after.map((row) => row.id).sort()).toEqual(before.map((row) => row.id).sort());
  });

  test("a size mismatch destroys the source and never finalizes the upload", async () => {
    const source = Readable.from([Buffer.from("short")]);
    await expect(storeReadableBlob(source, 100)).rejects.toMatchObject({ code: "BLOB_SIZE_MISMATCH" });
    expect(source.destroyed).toBe(true);
  });

  test("a missing chunk fails the readable and destroying a reader closes its iterator", async () => {
    const blob = await storeReadableBlob(Readable.from([Buffer.alloc(2 * chunkSize, 43)]));
    blobs.push(blob.id);
    const reader = createBlobReadable(blob.id);
    for await (const _value of reader) break;
    expect(reader.destroyed).toBe(true);
    await sql`DELETE FROM mail.message_part_chunks WHERE blob_id = ${blob.id}::uuid AND position = 1`;
    const broken = createBlobReadable(blob.id);
    const consume = async () => {
      for await (const _value of broken) {
        /* drain */
      }
    };
    await expect(consume()).rejects.toMatchObject({ code: "MAIL_BLOB_INCOMPLETE" });
    expect(broken.destroyed).toBe(true);
  });
});
