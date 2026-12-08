import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: claims of Core's running directory operations. A Core operation that changes a source's directory
 * claims its keys (`account:<id>`, `handle:<name>`, ...) in a short transaction before the first directory call and
 * removes them when it commits or gives up, so it holds no database lock while the directory works. A claim refuses a
 * second operation on the same key until it expires, and the owner switch refuses while a source has any claim.
 */
export const migrateAccountSourceOperations = async (db: typeof sql = sql): Promise<void> => {
  // Reads pg_class with the statement's snapshot; see account-source-writes for why not to_regclass.
  const installed = async (query: typeof sql) =>
    (await query`SELECT 1 FROM pg_class WHERE relname = 'source_operations' AND relnamespace = 'auth'::regnamespace`).length > 0;
  if (await installed(db)) return;
  await withTableLock(db, ["auth.sources"], async (tx) => {
    // Concurrent first starts: the later one waits here and finds the table.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.account-source-operations.migrate', 0))`;
    if (await installed(tx)) return;
    await tx`
      CREATE TABLE auth.source_operations (
        source text NOT NULL REFERENCES auth.sources(id) ON DELETE CASCADE,
        key text NOT NULL,
        operation_id uuid NOT NULL,
        operation text NOT NULL,
        started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        expires_at timestamptz NOT NULL,
        PRIMARY KEY (source, key)
      )
    `.simple();
  });
};
