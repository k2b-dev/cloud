import { z } from "zod";
import { type ResourcePrincipal, ResourcePrincipalSchema } from "../../contracts/capabilities";
import type { AccessSubject, ServiceAccountAccess } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { decodeAccountCategoryEnabled } from "../account-category-policy";
import { accountLockedSql } from "../account-lock";
import { ownAccountOfPersonSql } from "../accounts/group-sql";
import { reservedEmergencyIdentitySql } from "../accounts/identity";
import { toPgUuidArray } from "../postgres";
import type { ServiceAccount } from "../service-accounts";

/** Account authority only: no session, credential scopes, or content authority. */
export type ResourceReader = {
  principal: ResourcePrincipal;
  subject: AccessSubject;
  binding: Pick<ServiceAccount, "appId" | "resourceType" | "resourceId"> | null;
};

type UserRow = { id: string; category_enabled: string | null; reserved: boolean };
type AccountRow = {
  id: string;
  account_access: ServiceAccountAccess;
  owned_by_user_id: string | null;
  app_id: string | null;
  resource_type: string | null;
  resource_id: string | null;
};

/** Resolve at most 500 current accounts, including the person who owns an account, account-category policy, expiry, and FreeIPA locks.
 * Grants and resource bindings remain the resource provider's responsibility.
 */
export const resolveResourceReaders = async (principals: readonly ResourcePrincipal[]): Promise<ResourceReader[]> => {
  const input = z.array(ResourcePrincipalSchema).max(500).parse(principals);
  if (!input.length) return [];
  const userIds = input.flatMap((principal) => (principal.type === "user" ? [principal.userId] : []));
  const accountIds = input.flatMap((principal) => (principal.type === "service_account" ? [principal.serviceAccountId] : []));
  const accounts = await sql<AccountRow[]>`
    SELECT id, account_access, owned_by_user_id, app_id, resource_type, resource_id
    FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(accountIds)}::uuid[]) AND status = 'active'
  `;
  const users = await sql<UserRow[]>`
    SELECT u.id, category.value AS category_enabled, ${reservedEmergencyIdentitySql("u")} AS reserved FROM auth.users u
    LEFT JOIN settings.entries category ON category.key = 'user.category.' ||
      CASE WHEN u.provider = 'ipa' THEN 'freeipa' WHEN u.profile = 'guest' THEN 'guest' ELSE 'login' END || '.enabled'
    WHERE u.id = ANY(${toPgUuidArray([...userIds, ...accounts.flatMap((account) => (account.owned_by_user_id ? [account.owned_by_user_id] : []))])}::uuid[])
      AND (u.account_expires IS NULL OR u.account_expires > clock_timestamp())
      AND NOT ${accountLockedSql(sql`u.id`)}
  `;
  const enabled = new Map<string | null, boolean>();
  const allowedUsers = new Set<string>();
  // The emergency administrator signs in only in the browser, so an account of theirs never acts.
  const allowedOwners = new Set<string>();
  for (const user of users) {
    if (!enabled.has(user.category_enabled)) enabled.set(user.category_enabled, await decodeAccountCategoryEnabled(user.category_enabled));
    if (!enabled.get(user.category_enabled)) continue;
    allowedUsers.add(user.id);
    if (!user.reserved) allowedOwners.add(user.id);
  }
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  return input.flatMap((principal): ResourceReader[] => {
    if (principal.type === "user") {
      const userId = principal.userId.toLowerCase();
      return allowedUsers.has(userId) ? [{ principal, subject: { type: "user", userId }, binding: null }] : [];
    }
    const account = accountsById.get(principal.serviceAccountId.toLowerCase());
    if (!account) return [];
    if (account.account_access === "owner")
      return account.owned_by_user_id && allowedOwners.has(account.owned_by_user_id)
        ? [
            {
              principal,
              subject: { type: "user", userId: account.owned_by_user_id, delegatedByServiceAccountId: account.id },
              binding: null,
            },
          ]
        : [];
    // With rights of its own it still reads nothing while the person who owns it may not sign in.
    if (account.owned_by_user_id && !allowedOwners.has(account.owned_by_user_id)) return [];
    return [
      {
        principal,
        subject: { type: "service_account", serviceAccountId: account.id },
        binding:
          account.app_id !== null ? { appId: account.app_id, resourceType: account.resource_type, resourceId: account.resource_id } : null,
      },
    ];
  });
};

/**
 * Leaves out the accounts of people with rights of their own. Core asks no application whether such an account may read
 * something: its grants can be at rest, and an application with an older Cloud does not know that. Everybody else, also an
 * account that nobody knows, stays in the question.
 */
export const withoutOwnAccountsOfPeople = async (principals: readonly ResourcePrincipal[]): Promise<ResourcePrincipal[]> => {
  const accountIds = principals.flatMap((principal) => (principal.type === "service_account" ? [principal.serviceAccountId] : []));
  if (!accountIds.length) return [...principals];
  const rows = await sql<{ id: string }[]>`
    SELECT sa.id FROM auth.service_accounts sa WHERE sa.id = ANY(${toPgUuidArray(accountIds)}::uuid[]) AND ${ownAccountOfPersonSql()}
  `;
  const own = new Set(rows.map((row) => row.id));
  return principals.filter((principal) => principal.type !== "service_account" || !own.has(principal.serviceAccountId.toLowerCase()));
};
