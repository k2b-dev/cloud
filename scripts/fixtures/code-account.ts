import { sql } from "../../packages/cloud/src/runtime/clients";

/**
 * Adds the account of a Code as Core keeps it: `core` looks after it for one Code, and its technical name says who owns
 * that Code (`demo.item:<id>`, or `app:<id>` for an app). An account with only `kind = 'code'` is one whose Code is
 * gone, and the rules for access no longer treat that as Code.
 */
export const insertCodeAccount = async (
  owner: string,
  options: { id?: string; title?: string; groupId?: string } = {},
): Promise<{ id: string }> => {
  const id = options.id ?? crypto.randomUUID();
  const separator = owner.indexOf(":");
  const type = owner.slice(0, separator);
  await sql`INSERT INTO auth.service_accounts
      (id, name, kind, title, account_access, owned_by_type, owned_by_id, managed_by_app, managed_for_type, managed_for_id)
    VALUES (${id}::uuid, ${`code:${owner}`}, 'code', ${options.title ?? null}, 'own', ${type === "app" ? "cloud.app" : type},
      ${owner.slice(separator + 1)}, 'core', 'core.code', ${`fixture-${id}`})`;
  // Nobody can add Code to a group; a row left over from before must not count either.
  if (options.groupId)
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${id}::uuid, ${options.groupId}::uuid)`;
  return { id };
};
