import type {
  ServiceAccountAccess,
  ServiceAccountKind,
  ServiceAccountManager,
  ServiceAccountOwner,
  ServiceAccountOwnerWord,
} from "../contracts/shared";

/**
 * What the rules for access ask about a service account: who owns it, whose rights it uses, and which app looks after
 * it. Every account that Cloud loads has these facts.
 *
 * An account that code built without them has at most the older `kind`, which knows less. It is empty for two accounts of a
 * person: the one that the person gave rights of its own, and the one that Core keeps for an agent of the person, which has
 * all rights of the person. So an empty kind says nothing about the rights of an account.
 */
type AccountFacts = {
  kind?: ServiceAccountKind | null;
  appId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  owner?: ServiceAccountOwner;
  access?: ServiceAccountAccess;
  managedBy?: ServiceAccountManager | null;
};

/**
 * The account of a Code. It acts only through the mandate of its Code. One whose Code is gone has no manager any more, and
 * one from very long ago not even an owner: only the older `kind` still says what it was.
 */
export const isCodeAccount = (account: AccountFacts): boolean =>
  account.kind === "code" || (account.managedBy?.appId === "core" && account.managedBy.for?.type === "core.code");

/**
 * The account has no rights of its own and uses all current rights of the person who owns it, such as the account of a
 * personal key or of a personal agent.
 */
export const usesOwnerRights = (account: AccountFacts): boolean =>
  account.access === undefined ? account.kind === "user_delegated" : account.access === "owner";

/**
 * The person whose current rights this account uses, such as the account of a personal key or of a personal agent, or
 * null for an account with rights of its own. The facts alone say it: the database fills them for every account, while
 * the older `kind` and `delegatedUserId` stay empty for an account that Cloud keeps for a person.
 */
export const actsForPersonId = (account: Pick<AccountFacts, "owner" | "access">): string | null =>
  account.access === "owner" && account.owner?.kind === "person" ? account.owner.userId : null;

/** A person gave this account rights of its own: it reaches only what this person shared with it, and what is public. */
export const isOwnAccountOfPerson = (account: Pick<AccountFacts, "owner" | "access">): boolean =>
  account.owner?.kind === "person" && account.access === "own";

/** The account of a shared agent. It has rights of its own, and people give them to it as to an account of the organization. */
export const isSharedAgentAccount = (account: Pick<AccountFacts, "access" | "managedBy">): boolean =>
  account.access === "own" && account.managedBy?.appId === "core" && account.managedBy.for?.type === "core.agent";

/** Created by hand and owned by the organization: it disappears neither with a person nor with an object or an app. */
export const isOrganizationAccount = (account: AccountFacts): boolean =>
  account.owner === undefined || account.managedBy === undefined
    ? account.kind === "standalone" || account.kind === "agent"
    : account.owner.kind === "organization" && account.managedBy === null && !isCodeAccount(account);

/**
 * An app itself signs in with this account; an app can have several. The Code of an app is not one, although it belongs to
 * the app too. `signInAccountOfAppSql()` asks the same in a query.
 */
export const isSignInAccountOfApp = (account: AccountFacts): boolean =>
  account.resourceType === "cloud.app" && account.resourceId === account.appId;

/** Belongs to one object or to an app, and ends with it. The account of a Code has rules of its own, so it is not one. */
export const isAccountOfObject = (account: AccountFacts): boolean =>
  !isCodeAccount(account) && (account.owner === undefined ? account.kind === "resource_bound" : account.owner.kind === "resource");

const OWNER_OF_KIND: Record<ServiceAccountKind, ServiceAccountOwnerWord> = {
  standalone: "organization",
  agent: "organization",
  user_delegated: "person",
  resource_bound: "object",
  code: "code",
};

/**
 * Whose account it is, as `serviceAccountOwner` names it in a list: what a person reads beside the name. Never decide about
 * access with it. The account with which an app signs in is one of an object, and an account of Code whose Code is gone stays
 * `code`. The account of a shared agent belongs to this agent, but people share with it as with one of the organization, so it
 * has this word and stands in every list. `serviceAccountOwnerWordSql()` says the same in a query. Undefined if neither the
 * owner nor a known kind is there.
 */
export function serviceAccountOwnerWord(account: AccountFacts & { kind: ServiceAccountKind | null }): ServiceAccountOwnerWord;
export function serviceAccountOwnerWord(account: AccountFacts): ServiceAccountOwnerWord | undefined;
export function serviceAccountOwnerWord(account: AccountFacts): ServiceAccountOwnerWord | undefined {
  if (isCodeAccount(account)) return "code";
  if (isSharedAgentAccount(account)) return "organization";
  if (account.owner) return account.owner.kind === "resource" ? "object" : account.owner.kind;
  // Only an account of a person with rights of its own has no kind.
  if (account.kind === null) return "person";
  return account.kind && OWNER_OF_KIND[account.kind];
}
