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

/**
 * Leaves the account of a Code as it can come from a very old Cloud: with a technical name that does not say who owns the
 * Code, so the account has no owner either. Today's triggers refuse to write such a row, so they rest for this one.
 */
export const giveOldCodeAccountName = async (id: string): Promise<void> => {
  await sql.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    const renamed = await tx`UPDATE auth.service_accounts SET name = ${`code-before-${id}`}, owned_by_type = NULL, owned_by_id = NULL
      WHERE id = ${id}::uuid AND managed_for_type = 'core.code' RETURNING id`;
    if (renamed.length !== 1) throw new Error("The account of a Code is missing");
  });
};
