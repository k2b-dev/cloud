import type { ServiceAccountAccess } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { toPgUuidArray } from "../../services/postgres";
import type { ServiceAccountKind } from "../../services/service-accounts";
import type { Principal } from "./access";
import { type CodeAccountDisplayContext, codeAccountPresenter } from "./code-account-display";

/** The people behind these ids. One query; an id that nobody has is missing. */
export const namedUsers = async (ids: readonly string[]) => {
  if (!ids.length) return new Map<string, { displayName: string; avatarHash: string | null }>();
  const users = await sql<{ id: string; display_name: string; uid: string; avatar_hash: string | null }[]>`
    SELECT id, display_name, uid, avatar_hash
    FROM auth.users
    WHERE id = ANY(${toPgUuidArray([...ids])}::uuid[])
  `;
  return new Map(users.map((user) => [user.id, { displayName: user.display_name || user.uid, avatarHash: user.avatar_hash }]));
};

type NamedServiceAccount = {
  id: string;
  name: string;
  kind: ServiceAccountKind;
  title: string | null;
  handle: string | null;
  status: string;
  avatar_hash: string | null;
  owned_by_user_id: string | null;
  account_access: ServiceAccountAccess;
  deleted: boolean;
};

/**
 * The service accounts behind these ids, in one query. With `deleted` it also answers with what Cloud keeps of deleted
 * ones. Only a history asks for those: whoever grants a right must not find them.
 */
export const namedServiceAccounts = async (ids: readonly string[], options: { deleted?: boolean } = {}) => {
  if (!ids.length) return new Map<string, NamedServiceAccount>();
  const wanted = toPgUuidArray([...ids]);
  const accounts = options.deleted
    ? await sql<NamedServiceAccount[]>`
        SELECT id, name, kind, title, handle, status, avatar_hash, owned_by_user_id, account_access, false AS deleted
        FROM auth.service_accounts
        WHERE id = ANY(${wanted}::uuid[])
        UNION ALL
        SELECT id, name, kind, NULL, NULL, 'disabled', NULL, owned_by_user_id, account_access, true
        FROM auth.deleted_service_accounts kept
        WHERE id = ANY(${wanted}::uuid[]) AND NOT EXISTS (SELECT 1 FROM auth.service_accounts live WHERE live.id = kept.id)`
    : await sql<NamedServiceAccount[]>`
        SELECT id, name, kind, title, handle, status, avatar_hash, owned_by_user_id, account_access, false AS deleted
        FROM auth.service_accounts
        WHERE id = ANY(${wanted}::uuid[])`;
  return new Map(accounts.map((account) => [account.id, account]));
};

/**
 * Resolve display names for access entries.
 * Missing principals and audiences have no displayName; render with principalLabel.
 * Includes serviceAccountKind for existing service-account principals.
 */
export const resolveDisplayNames = async <
  T extends {
    principal: Principal;
    displayName?: string;
    groupLabel?: string;
    avatarHash?: string | null;
    serviceAccountKind?: ServiceAccountKind;
    serviceAccountHandle?: string;
    serviceAccountDescription?: string;
    serviceAccountHref?: string;
  },
>(
  entries: T[],
  context: CodeAccountDisplayContext = {},
): Promise<
  (Omit<
    T,
    | "displayName"
    | "groupLabel"
    | "avatarHash"
    | "serviceAccountKind"
    | "serviceAccountHandle"
    | "serviceAccountDescription"
    | "serviceAccountHref"
  > & {
    displayName?: string;
    groupLabel?: string;
    avatarHash?: string | null;
    serviceAccountKind?: ServiceAccountKind;
    serviceAccountHandle?: string;
    serviceAccountDescription?: string;
    serviceAccountHref?: string;
  })[]
> => {
  const userIds = entries.filter((e) => e.principal.type === "user").map((e) => (e.principal as { type: "user"; userId: string }).userId);

  const groupIds = entries
    .filter((e) => e.principal.type === "group")
    .map((e) => (e.principal as { type: "group"; groupId: string }).groupId);

  const serviceAccountIds = entries
    .filter((e) => e.principal.type === "service_account")
    .map((e) => (e.principal as { type: "service_account"; serviceAccountId: string }).serviceAccountId);

  const userNames = await namedUsers(userIds);

  const groupNames = new Map<string, string>();
  const groupLabels = new Map<string, string>();
  if (groupIds.length > 0) {
    const groups = await sql<{ id: string; name: string; label: string | null }[]>`
      SELECT id, name, label
      FROM auth.groups
      WHERE id = ANY(${toPgUuidArray(groupIds)}::uuid[])
    `;
    for (const group of groups) {
      groupNames.set(group.id, group.name);
      if (group.label != null) groupLabels.set(group.id, group.label);
    }
  }

  const serviceAccountsById = await namedServiceAccounts(serviceAccountIds);

  const presentCode = codeAccountPresenter(context);
  return Promise.all(
    entries.map(async (entry) => {
      const {
        displayName: _name,
        groupLabel: _label,
        avatarHash: _avatar,
        serviceAccountKind: _kind,
        serviceAccountHandle: _handle,
        serviceAccountHref: _href,
        serviceAccountDescription: _description,
        ...rest
      } = entry;
      let displayName: string | undefined;
      let groupLabel: string | undefined;
      let avatarHash: string | null | undefined;
      let serviceAccountKind: ServiceAccountKind | undefined;
      switch (entry.principal.type) {
        case "user": {
          const user = userNames.get(entry.principal.userId);
          displayName = user?.displayName;
          avatarHash = user?.avatarHash ?? null;
          break;
        }
        case "group":
          groupLabel = groupLabels.get(entry.principal.groupId);
          displayName = groupLabel ?? groupNames.get(entry.principal.groupId);
          break;
        case "service_account": {
          const serviceAccount = serviceAccountsById.get(entry.principal.serviceAccountId);
          if (serviceAccount?.kind === "code") {
            // Never preserve caller-supplied owner metadata across a change of viewer authority.
            return {
              ...rest,
              ...(await presentCode(serviceAccount)),
              serviceAccountKind: serviceAccount.kind,
            };
          }
          displayName = serviceAccount?.name;
          serviceAccountKind = serviceAccount?.kind;
          break;
        }
        case "authenticated":
          break;
        case "public":
          break;
      }
      return { ...rest, displayName, ...(groupLabel !== undefined ? { groupLabel } : {}), avatarHash, serviceAccountKind };
    }),
  );
};
