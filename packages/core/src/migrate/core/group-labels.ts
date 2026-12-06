import { sql } from "@k2b/cloud";
import { addColumns } from "@k2b/cloud/services/migration-ddl";

/** Labels never replace directory/POSIX names; existing groups need no backfill. */
export const migrateGroupLabels = async (db: typeof sql = sql): Promise<void> => {
  await addColumns(db, "auth.groups", { label: "TEXT" });
};
