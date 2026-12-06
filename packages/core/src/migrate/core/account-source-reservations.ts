import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: the last generation and observation time Core issued to a source (`accountSource.status()`), so every
 * reader gets a unique, increasing pair even when the database clock steps back. Constant defaults keep the change a
 * catalog update.
 */
export const migrateAccountSourceReservations = async (db: typeof sql = sql): Promise<void> => {
  const [present] = await db`SELECT 1 FROM pg_attribute
    WHERE attrelid = 'auth.sources'::regclass AND attname = 'reserved_generation' AND NOT attisdropped`;
  if (present) return;
  await withTableLock(db, "auth.sources", async (tx) => {
    await tx`ALTER TABLE auth.sources ADD COLUMN IF NOT EXISTS reserved_generation bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS reserved_observed_at timestamptz NOT NULL DEFAULT '-infinity'`.simple();
  });
};
