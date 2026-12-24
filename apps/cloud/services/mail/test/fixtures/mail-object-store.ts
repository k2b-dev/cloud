import { afterAll, beforeAll, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { bindProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { loadMailWriteBucket, MAIL_OBJECT_LIMIT, objectFile, storedBucket } from "../../src/service/blob-objects";

export function useMailObjectStore() {
  let privateDatabase = false;
  beforeAll(async () => {
    bindProcessApplicationId("mail");
    // Integration preload gives this suite its own database. Only remove its random keys.
    expect((await sql<{ name: string }[]>`SELECT current_database() AS name`)[0]?.name).toMatch(/^mail_.*_test$/);
    expect(await loadMailWriteBucket()).toBeNull();

    privateDatabase = true;
  });
  afterAll(async () => {
    if (!privateDatabase) return;
    const rows = await sql<
      { id: string; upload_id: string | null }[]
    >`SELECT object_id AS id,NULL::text AS upload_id FROM mail.message_part_blobs WHERE object_id IS NOT NULL
      UNION SELECT object_id,upload_id FROM mail.object_cleanup`;
    for (const { id, upload_id } of rows) {
      const file = objectFile({ bucket, id });
      if (upload_id) await file.upload.abort(upload_id);
      await file.delete();
    }
  });

  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": MAIL_OBJECT_LIMIT,
    "storage.deleted_object_retention_days": 30,
  });
  const bucket = storedBucket("default");
  return bucket;
}
