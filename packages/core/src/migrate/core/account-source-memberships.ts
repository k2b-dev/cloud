import { sql } from "@k2b/cloud";
import { addColumns } from "@k2b/cloud/services/migration-ddl";

/** Expand only: memberships follow their own observation; older rows use the account observation until first written. */
export const migrateAccountSourceMemberships = async (db: typeof sql = sql): Promise<void> => {
  await addColumns(db, "auth.users", { memberships_observed_at: "timestamptz" });
};
