import { sql } from "@k2b/cloud";

/**
 * No schema change; the ownership fence only gets stricter: it refuses a transaction with a frozen snapshot. A REPEATABLE READ or SERIALIZABLE
 * snapshot taken before the switch would still read `app_owned = false` after it gets the shared source lock, so
 * only READ COMMITTED writers pass. The check runs inside the call every writer and the fence trigger already make,
 * before the lock, and costs no statement of its own.
 */
export const migrateAccountSourceIsolation = async (db: typeof sql = sql): Promise<void> => {
  const installed = async (query: typeof sql) =>
    (
      await query`SELECT 1 FROM pg_proc WHERE oid = 'auth.account_source_owned(text)'::regprocedure
        AND prosrc LIKE '%transaction_isolation%'`
    ).length > 0;
  if (await installed(db)) return;
  await db.begin(async (tx) => {
    // Concurrent first starts replace the function once.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.account_source_isolation', 0))`;
    if (await installed(tx)) return;
    await tx`
      CREATE OR REPLACE FUNCTION auth.account_source_owned(p_source text) RETURNS boolean LANGUAGE plpgsql AS $$
      DECLARE v_owned boolean;
      BEGIN
        IF current_setting('transaction_isolation') IN ('repeatable read', 'serializable') THEN
          RAISE EXCEPTION 'Account source writes require a READ COMMITTED transaction'
            USING ERRCODE = '25000', CONSTRAINT = 'account_source_isolation';
        END IF;
        PERFORM pg_advisory_xact_lock_shared(hashtextextended('core.auth.source:' || p_source, 0));
        SELECT s.app_owned INTO v_owned FROM auth.sources s WHERE s.id = p_source;
        RETURN coalesce(v_owned, false);
      END $$
    `.simple();
  });
};
