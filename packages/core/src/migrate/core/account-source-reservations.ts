import { sql } from "@k2b/cloud";
import { addColumns } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: the last generation and observation time Core issued to a source (`accountSource.status()`), so every
 * reader gets a unique, increasing pair even when the database clock steps back. Constant defaults keep the change a
 * catalog update.
 */
export const migrateAccountSourceReservations = async (db: typeof sql = sql): Promise<void> => {
  await addColumns(db, "auth.sources", {
    reserved_generation: "bigint NOT NULL DEFAULT 0",
    reserved_observed_at: "timestamptz NOT NULL DEFAULT '-infinity'",
  });
};
