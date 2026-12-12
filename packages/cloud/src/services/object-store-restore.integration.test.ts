import { describe, expect, test } from "bun:test";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId, getProcessApplicationId } from "../_internal/process-identity";
import { sql } from "../runtime/clients";
import { storage } from "./object-store";
import { useTestSettings } from "./settings/settings.test-fixture";

const suite = suiteFor("s3", "database", "valkey");
suite("restoring Postgres and S3 together", () => {
  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 32 * 1024 ** 2,
  });

  describe("rehearsal", () => {
    test("a database backup restored within the deletion delay finds every object; an early delete shows up in the probe", async () => {
      const suffix = crypto.randomUUID().replaceAll("-", "");
      const previous = getProcessApplicationId();
      clearProcessApplicationId();
      bindProcessApplicationId(`restore-${suffix}`);
      const records = `restore_drill_${suffix}`;
      const backup = `restore_drill_backup_${suffix}`;
      const written: string[] = [];
      const write = async (key: string, body: string) => {
        written.push(key);
        // Bytes first, then the record: a committed record never names an object that does not exist.
        await storage.file(key).write(body);
        await sql`INSERT INTO ${sql(records)} (key, size) VALUES (${key}, ${Buffer.byteLength(body)})`;
      };
      const expected = async function* (table: string) {
        // S3 lists in UTF-8 byte order; the C collation sorts the same way.
        for (const row of await sql<{ key: string; size: number }[]>`SELECT key, size FROM ${sql(table)} ORDER BY key COLLATE "C"`)
          yield row;
      };
      try {
        await sql`CREATE TABLE ${sql(records)} (key TEXT PRIMARY KEY, size INTEGER NOT NULL)`.simple();
        await write("docs/a.txt", "first");
        await write("docs/b.txt", "second");
        await write("docs/c.txt", "third");
        await write("docs/äpfel.txt", "fourth");

        // The operator's database backup at T.
        await sql`CREATE TABLE ${sql(backup)} AS SELECT * FROM ${sql(records)}`.simple();

        // After T: b loses its record and waits for the deletion delay (its object stays); c is deleted at once,
        // which breaks the contract; e is new.
        await sql`DELETE FROM ${sql(records)} WHERE key IN ('docs/b.txt', 'docs/c.txt')`;
        await storage.file("docs/c.txt").delete();
        await write("docs/e.txt", "fifth");

        // The live state is consistent: every record has its object; the retained b is a leftover.
        expect(await storage.verify(expected(records), { prefix: "docs/" })).toEqual({
          checked: 3,
          problems: 0,
          findings: [],
          unexpected: 1,
        });

        // Restore the database to T against the live bucket and run the probe.
        expect(await storage.verify(expected(backup), { prefix: "docs/" })).toEqual({
          checked: 4,
          problems: 1,
          findings: [{ key: "docs/c.txt", problem: "missing", expectedSize: 5 }],
          unexpected: 1,
        });
      } finally {
        await Promise.all(
          written.map((key) =>
            storage
              .file(key)
              .delete()
              .catch(() => {}),
          ),
        );
        await sql`DROP TABLE IF EXISTS ${sql(records)}, ${sql(backup)}`.simple();
        clearProcessApplicationId();
        if (previous) bindProcessApplicationId(previous);
      }
    });
  });
});
