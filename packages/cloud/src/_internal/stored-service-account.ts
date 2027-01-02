import type { ServiceAccount } from "../services/service-accounts";

/**
 * The older description of a service account, as `auth.service_accounts` still stores it. Null for an account of a person
 * with rights of its own. Cloud fills it for a process of the version before, which reads it during an update. Nobody
 * outside the platform sees it, and who owns an account and whose rights it uses say its facts.
 */
export type StoredServiceAccountKind = "user_delegated" | "resource_bound" | "standalone" | "agent" | "code";

/**
 * An account as Cloud loads it: the public one and the two older columns. They travel along with the account wherever it is
 * stored, so that the version before can read it there. No entry point exports this type.
 */
export type StoredServiceAccount = ServiceAccount & { kind: StoredServiceAccountKind | null; delegatedUserId: string | null };

type StoredBeforeFacts = Omit<ServiceAccount, "owner" | "access" | "managedBy"> & Partial<StoredServiceAccount>;

const ownerOfKind = ({ kind, delegatedUserId, resourceType, resourceId }: StoredBeforeFacts): ServiceAccount["owner"] => {
  if (kind === "user_delegated" && delegatedUserId) return { kind: "person", userId: delegatedUserId };
  if (kind === "standalone" || kind === "agent" || kind === "code") return { kind: "organization" };
  // Also the answer with the fewest rights, for an account that says nothing else.
  return { kind: "resource", ref: { type: resourceType ?? "", id: resourceId ?? "" } };
};

/**
 * The account with its facts. Cloud loads every account with them, but one that an older release stored, such as with a
 * message that waits, has only the older columns. They decide as they did in that release.
 */
export const withAccountFacts = (account: StoredBeforeFacts): ServiceAccount => ({
  ...account,
  owner: account.owner ?? ownerOfKind(account),
  access: account.access ?? (account.kind === "user_delegated" ? "owner" : "own"),
  managedBy: account.managedBy ?? null,
});

const KINDS: readonly StoredServiceAccountKind[] = ["user_delegated", "resource_bound", "standalone", "agent", "code"];
/** The stored kind, which the public type of an account does not show. */
export const storedKindOf = (account: object): StoredServiceAccountKind | null =>
  ("kind" in account && KINDS.find((kind) => kind === account.kind)) || null;

/**
 * Whether this account was stored as that of a Code. Only an account whose Code is gone long ago needs the question: it has
 * neither a manager nor an owner any more, so its facts alone look like those of an account of the organization.
 */
export const isStoredAsCode = (account: object): boolean => storedKindOf(account) === "code";
