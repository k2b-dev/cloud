import { beforeAll, expect, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { coreSettings } from "@k2b/cloud/services";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { useMailObjectStore } from "../../test/fixtures/mail-object-store";
import { migrate } from "../migrate";
import { activateMailObjects, mailStorageLimits, probeMailBucket } from "./blob-activation";
import {
  BLOB_CHUNK_SIZE,
  collectMailObjects,
  loadMailWriteBucket,
  MAIL_OBJECT_LIMIT,
  mailWriteBucket,
  objectFile,
  reserveObject,
  verifyMailObject,
  writeMailObject,
} from "./blob-objects";
import {
  createAttachmentStream,
  createBlobReadable,
  deleteOrphanedBlobs,
  getStoredBlob,
  readAttachmentPrefix,
  readStoredBlobPrefix,
  type StoredBlob,
  storeReadableBlob,
} from "./message-blobs";

suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("Mail private object storage", () => {
  const bucket = useMailObjectStore();
  const duplicate = Buffer.from("A previously stored file");
  let existing: StoredBlob;
  beforeAll(async () => {
    existing = await storeReadableBlob(Readable.from([duplicate]));
    await coreSettings.set("storage.max_object_bytes", 32 * 1024 ** 2);
    expect((await mailStorageLimits()).supported).toBe(false);
    await expect(activateMailObjects(bucket)).rejects.toThrow();
    expect(mailWriteBucket()).toBeNull();
    await coreSettings.set("storage.max_object_bytes", MAIL_OBJECT_LIMIT);
    await probeMailBucket(bucket);
    expect(await activateMailObjects(bucket)).toBe(bucket);
  });
  test("the active bucket survives a restart and an outdated writer cannot fall back to SQL", async () => {
    await migrate();
    const markers = await sql<{ version: number; name: string }[]>`
      SELECT version, name FROM mail.schema_migrations WHERE version >= 6 ORDER BY version
    `;
    expect(markers).toEqual([
      { version: 6, name: "summary_entries" },
      { version: 7, name: "internal_notes" },
      { version: 8, name: "mail_object_storage" },
    ]);
    expect(await loadMailWriteBucket()).toBe(bucket);
    expect(await activateMailObjects(bucket)).toBe(bucket);
    await expect(
      sql`INSERT INTO mail.message_part_blobs (content_hash,byte_length,chunk_count) VALUES(repeat('a',64),1,1)`.execute(),
    ).rejects.toThrow("Mail object storage is active");
  });

  test("simultaneous uploads upgrade a legacy blob exactly once without replacing its id or losing the old bytes", async () => {
    const results = await Promise.all([0, 1].map(() => storeReadableBlob(Readable.from([duplicate]))));
    expect(results[0]).toEqual(results[1]);
    expect(results[0]?.id).toBe(existing.id);
    expect(results[0]?.object).toBeDefined();
    expect(await sql`SELECT 1 FROM mail.message_part_chunks WHERE blob_id=${existing.id}::uuid`).toHaveLength(1);
    expect(await sql`SELECT 1 FROM mail.object_cleanup WHERE object_id=${results[0]!.object!.id}::uuid`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM mail.object_cleanup WHERE retired_at IS NULL`).toHaveLength(1);
  });

  for (const size of [0, 1, BLOB_CHUNK_SIZE, 2 * BLOB_CHUNK_SIZE + 17]) {
    test(`full and ranged streams preserve ${size} bytes without reading SQL blocks`, async () => {
      const data = Buffer.alloc(size);
      for (let i = 0; i < size; i++) data[i] = (i + Math.floor(i / BLOB_CHUNK_SIZE)) % 251;
      const blob = await storeReadableBlob(Readable.from([data]), size);
      expect(blob.object).toBeDefined();
      expect(blob.chunkCount).toBe(0);
      expect(await getStoredBlob(blob.id)).toEqual(blob);
      expect(await sql`SELECT 1 FROM mail.message_part_chunks WHERE blob_id=${blob.id}::uuid`).toHaveLength(0);
      const full: Buffer[] = [];
      for await (const chunk of createBlobReadable(blob)) full.push(chunk);
      expect(Buffer.concat(full)).toEqual(data);
      expect(Buffer.from((await readStoredBlobPrefix(blob.id, 32)).bytes)).toEqual(data.subarray(0, 32));
      expect(Buffer.from(await readAttachmentPrefix(blob.id))).toEqual(data.subarray(0, 16));
      const start = Math.max(0, Math.floor(size / 2) - 11);
      const endExclusive = Math.min(size, start + 40);
      const access: boolean[] = [];
      const meter = await meterSql();
      try {
        const statements = await meter.during(async () => {
          const bytes = await new Response(
            createAttachmentStream({
              ...blob,
              blobId: blob.id,
              total: size,
              start,
              endExclusive,
              assertCurrentAccess: async (last) => {
                access.push(last);
              },
            }),
          ).bytes();
          expect(Buffer.from(bytes)).toEqual(data.subarray(start, endExclusive));
        });
        // The platform resolves the current default bucket once on each S3 request.
        // No block read or query per network chunk, even across a logical block boundary.
        expect(statements).toHaveLength(size ? 1 : 0);
        if (size) expect(statements[0]).toContain("settings.entries");
      } finally {
        await meter.close();
      }
      expect(access).toEqual(size === 0 ? [] : size > 2 * BLOB_CHUNK_SIZE ? [false, true] : [true]);
      if (size > 2 * BLOB_CHUNK_SIZE) {
        const stream = createAttachmentStream({
          ...blob,
          blobId: blob.id,
          total: size,
          start: 0,
          endExclusive: size,
          assertCurrentAccess: async (last) => {
            if (last) throw new Error("Revoked");
          },
        });
        await expect(new Response(stream).bytes()).rejects.toThrow("Revoked");
      }
    });
  }

  test("a checksum mismatch, lost publication and cancellation leave no readable file", async () => {
    const object = await reserveObject(sql, bucket);
    const digest = await writeMailObject(object, Readable.from(["stored"]));
    await expect(verifyMailObject(object, { ...digest, contentHash: "x" })).rejects.toMatchObject({ code: "MAIL_BLOB_INCOMPLETE" });
    await expect(storeReadableBlob(Readable.from(["bad"]), 9)).rejects.toThrow();
    const aborted = AbortSignal.abort();
    await expect(verifyMailObject(object, digest, aborted)).rejects.toThrow();
    expect(await sql`SELECT 1 FROM mail.message_part_blobs WHERE object_id=${object.id}::uuid`).toHaveLength(0);
    await sql`UPDATE mail.object_cleanup SET due_at=now()-interval '1 hour' WHERE object_id=${object.id}::uuid`;
    expect(await collectMailObjects()).toEqual({ removed: 1, failed: 0 });
    expect(await objectFile(object).exists()).toBe(false);
  });

  test("GC retires the last reference in SQL and honors the frozen restore window before physical deletion", async () => {
    const blob = await storeReadableBlob(Readable.from(["sweep a unique blob"]));
    const file = objectFile(blob.object!);
    await sql`UPDATE mail.message_part_blobs SET completed_at=now()-interval '2 hours' WHERE id=${blob.id}::uuid`;
    expect(await deleteOrphanedBlobs()).toBe(1);
    expect(await file.exists()).toBe(true);
    expect(
      await sql`SELECT 1 FROM mail.object_cleanup WHERE object_id=${blob.object!.id}::uuid AND due_at-retired_at=interval '30 days'`,
    ).toHaveLength(1);
    await coreSettings.set("storage.deleted_object_retention_days", 1);
    expect((await collectMailObjects()).removed).toBe(0);
    await sql`UPDATE mail.object_cleanup SET due_at=now()-interval '1 hour' WHERE object_id=${blob.object!.id}::uuid`;
    expect((await collectMailObjects()).removed).toBe(1);
    expect(await file.exists()).toBe(false);
    await coreSettings.set("storage.deleted_object_retention_days", 30);
  });
});
