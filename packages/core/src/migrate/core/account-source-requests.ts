import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";

/**
 * Expand only: an account request asks Core for a directory account, so once an application owns the directory
 * source (`freeipa`), no new request may land, also not from an older Core release. The insert takes the source's
 * lock shared (`auth.account_source_owned`), so it waits for a running takeover and fails after its commit.
 */
export const migrateAccountSourceRequests = async (db: typeof sql = sql): Promise<void> => {
  const installed = async (query: typeof sql) =>
    (
      await query`SELECT 1 FROM pg_trigger WHERE tgname = 'account_request_fence'
        AND tgrelid = 'auth.account_requests'::regclass`
    ).length > 0;
  if (await installed(db)) return;
  await withTableLock(db, ["auth.account_requests"], async (tx) => {
    // Concurrent first starts: the later one waits here and finds the trigger installed.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.account-source-requests.migrate', 0))`;
    await tx`SET LOCAL statement_timeout = '10s'`.simple();
    if (await installed(tx)) return;
    await tx`
      CREATE FUNCTION auth.account_request_fence() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF auth.account_source_owned('freeipa') THEN
          RAISE EXCEPTION 'An application owns account source freeipa'
            USING ERRCODE = '55000', CONSTRAINT = 'account_source_owned';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER account_request_fence BEFORE INSERT ON auth.account_requests
        FOR EACH ROW EXECUTE FUNCTION auth.account_request_fence();
    `.simple();
  });
};
