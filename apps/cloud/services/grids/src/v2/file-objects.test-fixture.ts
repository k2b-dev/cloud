import { sql, storage } from "@k2b/cloud";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { attachmentArea, attachmentPrefix } from "./file-objects";

export async function configureTestObjects() {
  if (!testInfra.s3) return;
  const settings = {
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 512 * 1024 * 1024,
  };
  for (const [key, value] of Object.entries(settings)) await writeKey(key, value);
  await invalidateSettingsCache(Object.keys(settings));
}

export async function clearTestObjects(bases: Iterable<string>) {
  if (!testInfra.s3) return;
  for (const id of bases) {
    const prefix = attachmentPrefix(id);
    for (;;) {
      const page = await storage.list({ prefix });
      for (const file of page.contents ?? []) await storage.file(file.key).delete();
      if (!page.isTruncated) break;
    }
    await sql`DELETE FROM grids.attachment_areas WHERE area=${attachmentArea(id)}`;
  }
}
