import { type StorageBucketId, sql } from "@k2b/cloud";
import { coreSettings } from "@k2b/cloud/services";
import { app } from "../config";
import { loadMailWriteBucket, MAIL_OBJECT_LIMIT, objectFile, reserveObject, storedBucket, verifyMailObject } from "./blob-objects";
import { OBJECT_STORAGE_NAME, OBJECT_STORAGE_VERSION } from "./blob-storage-schema";

export async function mailStorageLimits() {
  const selected = await app.settings.read("mail.storage_bucket");
  if (selected.stored === "unreadable") throw new Error("Unreadable Mail storage setting");
  const bucket = storedBucket(selected.value);
  const maxBytes = await coreSettings.get<number>("storage.max_object_bytes");
  const [inventory] = await sql<{ largest: string | number }[]>`
    SELECT COALESCE(max(byte_length),0) AS largest FROM mail.message_part_blobs WHERE complete
  `;
  const requiredBytes = Math.max(MAIL_OBJECT_LIMIT, Number(inventory?.largest));
  const supported = Number.isSafeInteger(maxBytes) && maxBytes >= requiredBytes;
  return { bucket, maxBytes, requiredBytes, supported };
}

/** Run only on an explicit operator request. Never probe a bucket during ordinary startup. */
export async function probeMailBucket(bucket: StorageBucketId, signal?: AbortSignal) {
  const object = await reserveObject(sql, bucket);
  const file = objectFile(object);
  let upload: string | undefined;
  try {
    upload = await file.upload.start({ signal });
    await sql`UPDATE mail.object_cleanup SET upload_id=${upload} WHERE object_id=${object.id}::uuid`;
    const bytes = new Uint8Array([0, 5, 64, 255]);
    const etag = await file.upload.part(upload, 1, bytes, { signal });
    await file.upload.complete(upload, [{ partNumber: 1, etag }], { maxBytes: bytes.length, signal });
    upload = undefined;
    await verifyMailObject(
      object,
      { byteLength: bytes.length, contentHash: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") },
      signal,
    );
    const range = await new Response(file.stream({ range: { start: 1, endExclusive: 3 }, signal })).bytes();
    if (range.byteLength !== 2 || range[0] !== 5 || range[1] !== 64) throw new Error("Mail storage range check failed");
  } finally {
    if (upload && (await file.upload.abort(upload)) === "unknown") throw new Error("Mail storage abort unconfirmed");
    await file.delete();
    if (await file.exists()) throw new Error("Mail storage delete check failed");
    await sql`DELETE FROM mail.object_cleanup WHERE object_id=${object.id}::uuid`;
  }
}

/** Enter object mode only after the external probe. Existing draft sessions may finish in their original format. */
export async function activateMailObjects(bucket: StorageBucketId, signal?: AbortSignal) {
  const limits = await mailStorageLimits();
  if (!limits.supported || bucket !== limits.bucket) throw new Error("Mail storage target or limit changed");
  signal?.throwIfAborted();
  await sql.begin(async (tx) => {
    await tx`SET LOCAL lock_timeout='2s'`.simple();
    await tx`LOCK TABLE mail.message_part_blobs,mail.mailbox_logo_versions IN SHARE ROW EXCLUSIVE MODE`.simple();
    const [existing] = await tx<
      { bucket: string }[]
    >`SELECT details->>'bucket' AS bucket FROM mail.schema_migrations WHERE version=${OBJECT_STORAGE_VERSION}`;
    if (existing) {
      if (existing.bucket !== bucket) throw new Error("Mail already uses a different bucket");
      return;
    }
    const [oversized] = await tx`SELECT 1 FROM mail.message_part_blobs WHERE complete AND byte_length>${limits.maxBytes} LIMIT 1`;
    if (oversized) throw new Error("A mail file exceeds the object limit");
    // Install both guards and the downgrade barrier atomically. A writer that has
    // not reloaded the activated bucket fails before it can create a legacy file.
    await tx`CREATE OR REPLACE FUNCTION mail.reject_legacy_file() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Mail object storage is active. Restart the writer.' USING ERRCODE='55000'; END
    $$`.simple();
    await tx`CREATE TRIGGER require_object_storage BEFORE INSERT ON mail.message_part_blobs
      FOR EACH ROW WHEN (NEW.database_copy) EXECUTE FUNCTION mail.reject_legacy_file()`.simple();
    await tx`CREATE TRIGGER require_object_logo BEFORE INSERT ON mail.mailbox_logo_versions
      FOR EACH ROW WHEN (NEW.content IS NOT NULL) EXECUTE FUNCTION mail.reject_legacy_file()`.simple();
    signal?.throwIfAborted();
    await tx`INSERT INTO mail.schema_migrations(version,name,details) VALUES (${OBJECT_STORAGE_VERSION},${OBJECT_STORAGE_NAME},${{ bucket }}::jsonb)`;
  });
  return loadMailWriteBucket();
}
