import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: Core's one-time tickets for a takeover of a whole account source (`accountSource.takeOverSource`).
 * An administrator issues one on Core's confirmation page for the fingerprint of a preview; Core keeps the SHA-256 of
 * the token, never the token. One ticket per source, valid for 15 minutes; a newer ticket replaces it.
 */
export const migrateAccountSourceSwitchTickets = async (db: typeof sql = sql): Promise<void> => {
  // pg_class with the statement's snapshot: a start that waited for another one sees the table it created.
  const installed = async (query: typeof sql) =>
    (await query`SELECT 1 FROM pg_class WHERE relname = 'source_switch_tickets' AND relnamespace = 'auth'::regnamespace`).length > 0;
  if (await installed(db)) return;
  // The foreign keys lock the referenced tables; the wait is bounded and retried.
  await withTableLock(db, ["auth.users", "auth.sources"], async (tx) => {
    // Concurrent first starts: the later one waits here and finds the table installed.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.account-source-switch-tickets.migrate', 0))`;
    await tx`SET LOCAL statement_timeout = '10s'`.simple();
    if (await installed(tx)) return;
    await tx`
      CREATE TABLE auth.source_switch_tickets (
        id text PRIMARY KEY,
        source text NOT NULL,
        issued_by uuid NOT NULL,
        auth_epoch bigint NOT NULL,
        fingerprint text NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT source_switch_tickets_source_fkey FOREIGN KEY (source) REFERENCES auth.sources(id) ON DELETE CASCADE,
        CONSTRAINT source_switch_tickets_issued_by_fkey FOREIGN KEY (issued_by) REFERENCES auth.users(id) ON DELETE CASCADE,
        CONSTRAINT source_switch_tickets_source UNIQUE (source)
      )
    `.simple();
  });
};
