import { accessMessages } from "../../access/messages";
import { AGENT_RESOURCE_TYPE } from "../../ai/agents/contracts";
import { sql } from "../../runtime/clients";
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
 * What a list shows about a service account that an app looks after, from the two columns of its row: the account of an
 * agent is an agent and not a key, and no such account gets "Manage". `resolveDisplayNames()` already adds this. Only a
 * list that reads the accounts of its entries itself needs it, after the kind it read. It decides nothing about rights.
 */
export const managedAccountDisplay = (
  account: { managed_by_app: string | null; managed_for_type: string | null },
  locale?: string,
): { serviceAccountKind?: "agent"; serviceAccountDescription?: string; serviceAccountManagedByApp?: true } => ({
  ...(account.managed_for_type === AGENT_RESOURCE_TYPE
    ? { serviceAccountKind: "agent", serviceAccountDescription: accessMessages.resolve(locale ? [locale] : []).t.agent }
    : {}),
  ...(account.managed_by_app !== null ? { serviceAccountManagedByApp: true } : {}),
});

/**
 * Resolve display names for access entries.
 * Missing principals and audiences have no displayName; render with principalLabel.
 * Includes serviceAccountKind for existing service-account principals. It is only for showing the account, never for a
 * decision about rights: the account of an agent is shown as `agent`, and its stored kind is another one. Includes also the
 * name of the person who owns the account. Hand that name only to somebody who may read the whole list; `toAccessMember()`
 * leaves it out.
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
    serviceAccountManagedByApp?: true;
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
    | "serviceAccountKind"
    | "serviceAccountHandle"
    | "serviceAccountDescription"
    | "serviceAccountHref"
    | "serviceAccountManagedByApp"
    | "serviceAccountOwnerName"
  > & {
    displayName?: string;
    groupLabel?: string;
    avatarHash?: string | null;
    serviceAccountKind?: ServiceAccountKind;
    serviceAccountHandle?: string;
    serviceAccountDescription?: string;
    serviceAccountHref?: string;
    serviceAccountManagedByApp?: true;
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

  type AccountRow = {
    id: string;
    name: string;
    kind: ServiceAccountKind | null;
    title: string | null;
    handle: string | null;
    status: string;
    owner_name: string | null;
    managed_by_app: string | null;
    managed_for_type: string | null;
  };
  const serviceAccountsById = new Map<string, AccountRow>();
  if (serviceAccountIds.length > 0) {
    const serviceAccounts = await sql<AccountRow[]>`
      SELECT account.id, account.name, account.kind, account.title, account.handle, account.status, account.managed_by_app,
        account.managed_for_type, COALESCE(NULLIF(owner.display_name, ''), owner.uid) AS owner_name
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
        serviceAccountKind: _kind,
        serviceAccountHandle: _handle,
        serviceAccountHref: _href,
        serviceAccountDescription: _description,
        serviceAccountManagedByApp: _managedByApp,
        serviceAccountOwnerName: _owner,
        ...rest
      } = entry;
      let displayName: string | undefined;
      let groupLabel: string | undefined;
      let avatarHash: string | null | undefined;
      let serviceAccountKind: ServiceAccountKind | undefined;
      let managed: ReturnType<typeof managedAccountDisplay> = {};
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
              serviceAccountKind: serviceAccount.kind,
            };
          }
          displayName = serviceAccount?.name;
          // An account of a person with rights of its own has no kind to show.
          serviceAccountKind = serviceAccount?.kind ?? undefined;
          if (serviceAccount) managed = managedAccountDisplay(serviceAccount, context.locale);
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
        serviceAccountKind,
        ...managed,
        ...(ownerName ? { serviceAccountOwnerName: ownerName } : {}),
      };
    }),
  );
};
