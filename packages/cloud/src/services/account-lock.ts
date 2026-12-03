import type { SQLQuery } from "bun";
import { sql } from "../runtime/clients";

/**
 * True unless the account has an explicitly active status. No credential of a locked or removed account
 * works: sessions, sign-ins, API keys, OAuth tokens, invocations and mandates all check it. Unlocking in FreeIPA
 * clears it at the next sync. `userId` is an SQL expression for the account's ID.
 */
export const accountLockedSql = (userId: SQLQuery): SQLQuery =>
  sql`NOT EXISTS (SELECT 1 FROM auth.users account_state WHERE account_state.id = ${userId} AND account_state.status = 'active')`;

export const isAccountLocked = async (userId: string, db: typeof sql = sql): Promise<boolean> => {
  const [row] = await db<{ locked: boolean }[]>`SELECT ${accountLockedSql(sql`${userId}::uuid`)} AS locked`;
  return row?.locked !== false;
};
