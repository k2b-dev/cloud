import type { SQL } from "bun";
import { sql } from "../../runtime/clients";
import { addColumns, createIndexes, withTableLock } from "../migration-ddl";
import { ensureSchema } from "../postgres";

/** Core owns writes; applications and the gateway need SELECT on these platform tables. */
export const migrateStorageBuckets = async (db: SQL = sql): Promise<void> => {
  await withTableLock(db, ["platform.storage_buckets", "platform.storage_bucket_checks"], async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.storage_buckets.migrations', 0))`;
    await ensureSchema(tx, "platform");
    await tx`CREATE TABLE IF NOT EXISTS platform.storage_buckets (
      id UUID PRIMARY KEY, name TEXT NOT NULL, inherit_access BOOLEAN NOT NULL,
      endpoint TEXT, region TEXT, bucket TEXT NOT NULL, credentials_encrypted TEXT,
      removed_at TIMESTAMPTZ, revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_by TEXT,
      CHECK (inherit_access OR (endpoint IS NOT NULL AND region IS NOT NULL))
    )`.simple();
    await createIndexes(tx, "platform.storage_buckets", [
      { name: "storage_buckets_active_name", unique: true, definition: "(lower(name)) WHERE removed_at IS NULL" },
    ]);
    await tx`CREATE TABLE IF NOT EXISTS platform.storage_bucket_checks (
      bucket_id TEXT PRIMARY KEY CHECK (bucket_id = 'default' OR bucket_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
      signature TEXT NOT NULL, ok BOOLEAN NOT NULL, step TEXT CHECK (step IN ('config','connect','list','write','read','delete')),
      checked_at TIMESTAMPTZ NOT NULL DEFAULT now(), code VARCHAR(64), message VARCHAR(160)
    )`.simple();
    await addColumns(tx, "platform.storage_bucket_checks", { code: "VARCHAR(64)", message: "VARCHAR(160)" });
    const [constraint] = await tx<{ current: boolean }[]>`
      SELECT pg_get_constraintdef(oid) LIKE '%''connect''%'
        AND pg_get_constraintdef(oid) LIKE '%''list''%' AS current
      FROM pg_catalog.pg_constraint
      WHERE conrelid = 'platform.storage_bucket_checks'::regclass AND conname = 'storage_bucket_checks_step_check'`;
    if (!constraint?.current) {
      if (constraint) await tx`ALTER TABLE platform.storage_bucket_checks DROP CONSTRAINT storage_bucket_checks_step_check`.simple();
      await tx`ALTER TABLE platform.storage_bucket_checks ADD CONSTRAINT storage_bucket_checks_step_check
        CHECK (step IN ('config','connect','list','write','read','delete'))`.simple();
    }
  });
};
