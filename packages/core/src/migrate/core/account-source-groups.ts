import { sql } from "@k2b/cloud";
import { addColumns, withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: single group writes of an account source. `auth.groups.source_observed_at` is when the source observed
 * the group as written; `auth.source_group_tombstones` keeps a removed group's observation time, so an older snapshot
 * neither brings the group back nor resets its fields. A final snapshot observed later clears the tombstones. Constant
 * defaults keep the column a catalog update.
 */
export const migrateAccountSourceGroups = async (db: typeof sql = sql): Promise<void> => {
  await addColumns(db, "auth.groups", { source_observed_at: "timestamptz NOT NULL DEFAULT '-infinity'" });
  // The foreign key locks auth.sources while the table is created.
  const [table] = await db`SELECT to_regclass('auth.source_group_tombstones') AS name`;
  if (table?.name) return;
  await withTableLock(db, "auth.sources", async (tx) => {
    // Concurrent first starts create the table once.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.source_group_tombstones', 0))`;
    // A plain catalog read: to_regclass() can still answer from a cache that misses a table created meanwhile.
    const created = await tx`SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'auth' AND c.relname = 'source_group_tombstones'`;
    if (created.length) return;
    await tx`
      CREATE TABLE auth.source_group_tombstones (
        source text NOT NULL REFERENCES auth.sources(id) ON DELETE CASCADE,
        external_id text NOT NULL,
        observed_at timestamptz NOT NULL,
        PRIMARY KEY (source, external_id)
      )
    `.simple();
  });
};
