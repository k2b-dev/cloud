import type { ServiceAccountOwnerWord } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { serviceAccountOwnerWordSql } from "../../services/accounts/group-sql";
import { toPgUuidArray } from "../../services/postgres";
import type { ServiceAccountKind } from "../../services/service-accounts";
import type { Principal } from "./access";
import { type CodeAccountDisplayContext, codeAccountPresenter } from "./code-account-display";

/** The people behind these ids. One query; an id that nobody has is missing. */
export const namedUsers = async (ids: readonly string[], db = sql) => {
  if (!ids.length) return new Map<string, { displayName: string; signInName: string; avatarHash: string | null }>();
  const users = await db<{ id: string; display_name: string; uid: string; avatar_hash: string | null }[]>`
    SELECT id, display_name, uid, avatar_hash
    FROM auth.users
    WHERE id = ANY(${toPgUuidArray([...ids])}::uuid[])
  `;
  return new Map(
    users.map((user) => [user.id, { displayName: user.display_name || user.uid, signInName: user.uid, avatarHash: user.avatar_hash }]),
  );
};

/**
 * Resolve display names for access entries.
 * Missing principals and audiences have no displayName; render with principalLabel.
 * Existing service-account principals get serviceAccountOwner, the older serviceAccountKind, and the name of the person who
 * owns the account. Hand that name only to somebody who may read the whole list; `toAccessMember()` leaves it out.
 */
export const resolveDisplayNames = async <
  T extends {
    principal: Principal;
    displayName?: string;
    groupLabel?: string;
    avatarHash?: string | null;
    serviceAccountOwner?: ServiceAccountOwnerWord;
    serviceAccountKind?: ServiceAccountKind;
    serviceAccountHandle?: string;
    serviceAccountDescription?: string;
    serviceAccountHref?: string;
    serviceAccountOwnerName?: string;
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
    | "serviceAccountOwner"
    | "serviceAccountKind"
    | "serviceAccountHandle"
    | "serviceAccountDescription"
    | "serviceAccountHref"
    | "serviceAccountOwnerName"
  > & {
    displayName?: string;
    groupLabel?: string;
    avatarHash?: string | null;
    serviceAccountOwner?: ServiceAccountOwnerWord;
    serviceAccountKind?: ServiceAccountKind;
    serviceAccountHandle?: string;
    serviceAccountDescription?: string;
    serviceAccountHref?: string;
    serviceAccountOwnerName?: string;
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

  const serviceAccountsById = new Map<
    string,
    {
      id: string;
      name: string;
      kind: ServiceAccountKind | null;
      title: string | null;
      handle: string | null;
      status: string;
      owner_word: ServiceAccountOwnerWord;
      owner_name: string | null;
    }
  >();
  if (serviceAccountIds.length > 0) {
    const serviceAccounts = await sql<
      {
        id: string;
        name: string;
        kind: ServiceAccountKind | null;
        title: string | null;
        handle: string | null;
        status: string;
        owner_word: ServiceAccountOwnerWord;
        owner_name: string | null;
      }[]
    >`
      SELECT account.id, account.name, account.kind, account.title, account.handle, account.status,
        ${serviceAccountOwnerWordSql(sql`account`)} AS owner_word,
        COALESCE(NULLIF(owner.display_name, ''), owner.uid) AS owner_name
      FROM auth.service_accounts account
      LEFT JOIN auth.users owner ON owner.id = account.owned_by_user_id
      WHERE account.id = ANY(${toPgUuidArray(serviceAccountIds)}::uuid[])
    `;
    for (const serviceAccount of serviceAccounts) {
      serviceAccountsById.set(serviceAccount.id, serviceAccount);
    }
  }

  const presentCode = codeAccountPresenter(context);
  return Promise.all(
    entries.map(async (entry) => {
      const {
        displayName: _name,
        groupLabel: _label,
        avatarHash: _avatar,
        serviceAccountOwner: _ownerWord,
        serviceAccountKind: _kind,
        serviceAccountHandle: _handle,
        serviceAccountHref: _href,
        serviceAccountDescription: _description,
        serviceAccountOwnerName: _owner,
        ...rest
      } = entry;
      let displayName: string | undefined;
      let groupLabel: string | undefined;
      let avatarHash: string | null | undefined;
      let serviceAccountOwner: ServiceAccountOwnerWord | undefined;
      let serviceAccountKind: ServiceAccountKind | undefined;
      let ownerName: string | null | undefined;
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
              serviceAccountOwner: serviceAccount.owner_word,
              serviceAccountKind: serviceAccount.kind,
            };
          }
          displayName = serviceAccount?.name;
          serviceAccountOwner = serviceAccount?.owner_word;
          // An account of a person with rights of its own has no kind to show.
          serviceAccountKind = serviceAccount?.kind ?? undefined;
          ownerName = serviceAccount?.owner_name;
          break;
        }
        case "authenticated":
          break;
        case "public":
          break;
      }
      return {
        ...rest,
        displayName,
        ...(groupLabel !== undefined ? { groupLabel } : {}),
        avatarHash,
        ...(serviceAccountOwner ? { serviceAccountOwner } : {}),
        serviceAccountKind,
        ...(ownerName ? { serviceAccountOwnerName: ownerName } : {}),
      };
    }),
  );
};
