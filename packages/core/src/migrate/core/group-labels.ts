import { sql } from "@k2b/cloud";
import { addColumns } from "@k2b/cloud/services/migration-ddl";

/** Labels never replace directory/POSIX names; existing groups need no backfill. */
export const migrateGroupLabels = async () => {
  await addColumns(sql, "auth.groups", { label: "TEXT" });
};
