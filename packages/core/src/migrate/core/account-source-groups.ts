import { sql } from "@k2b/cloud";
import { addColumns, createIndexes, withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: single group writes of an account source. `auth.groups.source_observed_at` is when the source observed
 * the group as written; `auth.source_group_tombstones` keeps a removed group's observation time, so an older snapshot
 * neither brings the group back nor resets its fields. A final snapshot observed later clears the tombstones. Constant
 * defaults keep the column a catalog update. One external ID names at most one group of a source.
 */
export const migrateAccountSourceGroups = async (db: typeof sql = sql): Promise<void> => {
  await addColumns(db, "auth.groups", { source_observed_at: "timestamptz NOT NULL DEFAULT '-infinity'" });
  await createIndexes(db, "auth.groups", [
    { name: "groups_source_external_id", definition: "(source, external_id) WHERE external_id IS NOT NULL", unique: true },
  ]);
  // The foreign key locks auth.sources while the table is created.
  const [table] = await db`SELECT to_regclass('auth.source_group_tombstones') AS name`;
  if (table?.name) return;
  await withTableLock(db, "auth.sources", async (tx) => {
    const [created] = await tx`SELECT to_regclass('auth.source_group_tombstones') AS name`;
    if (created?.name) return;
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
