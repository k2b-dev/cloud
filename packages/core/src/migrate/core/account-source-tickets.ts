import { sql } from "@k2b/cloud";

/**
 * Expand only: Core's one-time tickets for moving a Core account into an account source (`accountSource.changeSource`).
 * One open ticket per account and source; a newer ticket replaces it. An administrator's ticket expires, a person's
 * ticket for their own request lasts until it is used, dropped, or the account's sign-in epoch changes.
 */
export const migrateAccountSourceTickets = async (db: typeof sql = sql): Promise<void> => {
  await db`
    CREATE TABLE IF NOT EXISTS auth.source_change_tickets (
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
};
