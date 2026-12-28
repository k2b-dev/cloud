import { sql } from "@k2b/cloud";
import { withTableLock } from "@k2b/cloud/services/migration-ddl";
import type { SQL } from "bun";

/**
 * A key without scopes of its own has `NULL`: only the access of its account limits it. An empty list opens nothing;
 * `service-account-changeover.ts` converts the keys from before, for which it could mean everything. And because every
 * key of a person gets an account of its own, a person may now have several.
 */
export const migrate = async (db: SQL = sql): Promise<void> => {
  const [scopes] = await db`SELECT 1 FROM pg_attribute WHERE attrelid = 'auth.service_account_credentials'::regclass
    AND attname = 'scopes' AND attnotnull`;
  if (scopes)
    await withTableLock(db, "auth.service_account_credentials", (tx) =>
      tx.unsafe("ALTER TABLE auth.service_account_credentials ALTER COLUMN scopes DROP NOT NULL").simple(),
    );
  const [index] = await db`SELECT 1 WHERE to_regclass('auth.uniq_service_accounts_user_delegated') IS NOT NULL`;
  if (index)
    await withTableLock(db, "auth.service_accounts", (tx) => tx`DROP INDEX IF EXISTS auth.uniq_service_accounts_user_delegated`.simple());
};
