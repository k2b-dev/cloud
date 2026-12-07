import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: Core's one-time tickets for moving a Core account into an account source (`accountSource.changeSource`).
 * One open ticket per account and source; a newer ticket replaces it. An administrator's ticket expires, a person's
 * ticket for their own request lasts until it is used, dropped, or the account's sign-in epoch changes.
 */
export const migrateAccountSourceTickets = async (db: typeof sql = sql): Promise<void> => {
  // pg_class with the statement's snapshot: a start that waited for another one sees the table it created.
  const installed = async (query: typeof sql) =>
    (await query`SELECT 1 FROM pg_class WHERE relname = 'source_change_tickets' AND relnamespace = 'auth'::regnamespace`).length > 0;
  if (await installed(db)) return;
  // The foreign keys lock the referenced tables; the wait is bounded and retried.
  await withTableLock(db, ["auth.users", "auth.sources"], async (tx) => {
    // Concurrent first starts: the later one waits here and finds the table installed.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.account-source-tickets.migrate', 0))`;
    await tx`SET LOCAL statement_timeout = '10s'`.simple();
    if (await installed(tx)) return;
    await tx`
      CREATE TABLE auth.source_change_tickets (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        source text NOT NULL REFERENCES auth.sources(id) ON DELETE CASCADE,
        auth_epoch bigint NOT NULL,
        issued_by uuid REFERENCES auth.users(id) ON DELETE CASCADE,
        request text,
        expires_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT source_change_tickets_account_source UNIQUE (account_id, source),
        CONSTRAINT source_change_tickets_kind CHECK (
          (issued_by IS NOT NULL AND request IS NULL AND expires_at IS NOT NULL)
          OR (issued_by IS NULL AND request IS NOT NULL AND expires_at IS NULL))
      )
    `.simple();
  });
};
