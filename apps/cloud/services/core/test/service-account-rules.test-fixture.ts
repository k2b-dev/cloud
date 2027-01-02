import { sql } from "@k2b/cloud";
import type { SQL } from "bun";

const OWN = "(account.owned_by_user_id IS NOT NULL AND account.account_access = 'own')";
/** An app looks after it, and it is not the account with which the app itself signs in. */
const KEPT_BY_APP = `(account.managed_by_app IS NOT NULL AND (account.owned_by_type = 'cloud.app'
  AND account.owned_by_id = account.managed_by_app AND account.managed_for_type IS NULL) IS NOT TRUE)`;
const OF_APP =
  "((account.kind = 'resource_bound' AND account.resource_type = 'cloud.app' AND account.resource_id = account.app_id) IS TRUE)";

/** The rules for the keys, grants and mandates of service accounts, said once more: which rows must not be there. */
export const FORBIDDEN_ROWS: Record<string, string> = {
  "a grant without a basis for an account of a person with rights of its own": `auth.access WHERE ${OWN} AND basis_id IS NULL`,
  "Manage for an account of a person with rights of its own": `auth.access WHERE ${OWN} AND permission = 'admin'`,
  "a basis at another account": `auth.access WHERE NOT ${OWN} AND basis_id IS NOT NULL`,
  "a grant for the account of a personal agent":
    "auth.access WHERE account.managed_for_type = 'core.agent' AND account.account_access = 'owner'",
  "Manage for an account that an app looks after": "auth.access WHERE account.managed_by_app IS NOT NULL AND permission = 'admin'",
  "a key for an account that an app looks after": `auth.service_account_credentials WHERE ${KEPT_BY_APP}`,
  "a key for an account of Code": "auth.service_account_credentials WHERE account.kind = 'code'",
  "the key of an app for another account": `auth.service_account_credentials WHERE held.kind = 'app_key' AND NOT ${OF_APP}`,
  "a key with scopes for an account of a person with rights of its own": `auth.service_account_credentials WHERE ${OWN}
    AND (held.kind <> 'api_token' OR held.scopes IS NOT NULL)`,
  "a mandate for an account of a person with rights of its own": `auth.mandates WHERE ${OWN}`,
  "a second mandate for the account of an agent": `auth.mandates WHERE account.managed_for_type = 'core.agent'
    AND (held.owner_app_id = 'core' AND held.workload_type = 'agent') IS NOT TRUE`,
  "an active mandate that another person created, for an account with all rights of its person": `auth.mandates WHERE account.account_access = 'owner'
    AND held.state = 'active' AND held.created_by_user_id IS DISTINCT FROM account.owned_by_user_id`,
};

/** The rows that break one of {@link FORBIDDEN_ROWS}, as `rule: account`. */
export const brokenRules = async (db: SQL = sql): Promise<string[]> => {
  const questions = Object.entries(FORBIDDEN_ROWS).map(([rule, rows]) => {
    const [table, condition] = rows.split(" WHERE ") as [string, string];
    const account = table === "auth.mandates" ? "subject_service_account_id" : "service_account_id";
    return `SELECT '${rule}: ' || account.id AS broken FROM ${table} held JOIN auth.service_accounts account
      ON account.id = held.${account} WHERE ${condition}`;
  });
  return (await db.unsafe<{ broken: string }[]>(questions.join(" UNION ALL "))).map((row) => row.broken);
};
