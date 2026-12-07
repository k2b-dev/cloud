import { sql } from "@k2b/cloud";
import { addColumns } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: single group writes of an account source. `auth.groups.source_observed_at` is when the source observed
 * the group as written; `auth.source_group_tombstones` keeps a removed group's observation time, so an older snapshot
 * neither brings the group back nor resets its fields. A final snapshot observed later clears the tombstones. Constant
 * defaults keep the column a catalog update.
 */
export const migrateAccountSourceGroups = async (db: typeof sql = sql): Promise<void> => {
  await addColumns(db, "auth.groups", { source_observed_at: "timestamptz NOT NULL DEFAULT '-infinity'" });
  await db`
    CREATE TABLE IF NOT EXISTS auth.source_group_tombstones (
      source text NOT NULL REFERENCES auth.sources(id) ON DELETE CASCADE,
      external_id text NOT NULL,
      observed_at timestamptz NOT NULL,
      PRIMARY KEY (source, external_id)
    )
  `.simple();
};
