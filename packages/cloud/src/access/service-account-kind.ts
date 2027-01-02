import type { AccessEntry, ServiceAccountAccess, ServiceAccountOwnerWord } from "../contracts/shared";
import type { accessMessages } from "./messages";

type Words = ReturnType<typeof accessMessages.resolve>["t"];

/** Whose account it is, as an entry says it. An app that was built before these fields sends none of them. */
export type AccountOwner = {
  serviceAccountOwner?: ServiceAccountOwnerWord;
  serviceAccountAccess?: ServiceAccountAccess;
  /** An app looks after the account, such as that of an agent. */
  serviceAccountManagedByApp?: true;
};
/** An account as a list knows it. `permission`: what its stored entry gives it now. */
export type AccountFacts = AccountOwner & Partial<Pick<AccessEntry, "serviceAccountOwnerName" | "permission">>;

/**
 * The service accounts that Code of an object or an app runs as. They never reach the search by name, only by their
 * handle.
 */
export const isCodeAccount = (account: AccountOwner): boolean => account.serviceAccountOwner === "code";

/**
 * Accounts that get at most Edit. Whoever edits a Code would act with its right to manage, and the account of a person
 * never gets more than that person can take away again. An account that an app looks after, such as that of an agent,
 * disappears without the rules for the last manager. The account of an object manages that one object only. An entry
 * does not name the object, so Manage is kept where the account has it, and given in the section of the object.
 * The server refuses all of them.
 */
export const cannotManage = (account: AccountFacts): boolean =>
  isCodeAccount(account) ||
  account.serviceAccountManagedByApp === true ||
  account.serviceAccountOwner === "person" ||
  account.serviceAccountOwnerName !== undefined ||
  (account.serviceAccountOwner === "object" && account.permission !== "admin");

/**
 * Whose account it is, and, for an entry that gives no access now, what makes it count again. Empty for every other entry.
 * `yours`: the reader owns the account.
 */
export const ownerAndPauseLine = (
  entry: Pick<AccessEntry, "serviceAccountOwnerName" | "atRest">,
  t: Words,
  options: { yours?: boolean } = {},
): string => {
  const owner = entry.serviceAccountOwnerName;
  const pause = entry.atRest
    ? [t.atRestMark, owner && (options.yours ? t.atRestUntilYou : t.atRestUntil({ owner }))].filter(Boolean).join(" ")
    : "";
  return [owner && t.belongsTo({ owner }), pause].filter(Boolean).join(" · ");
};

/**
 * The one icon and label for a service account, by whose it is, shared by the
 * permission editor rows, the principal picker, and entity search so the same
 * account never appears under different names.
 *
 * Apps bundle their own copy of this mapping, so a word added later by Core
 * falls back to the key icon without a label instead of breaking the list.
 */
export const serviceAccountKindDisplay = (account: AccountOwner, t: Words): { icon: string; label?: string } => {
  switch (account.serviceAccountOwner) {
    case "organization":
      return { icon: "ti-robot", label: t.organizationServiceAccount };
    case "person":
      return account.serviceAccountAccess === "owner" ? { icon: "ti-user-key", label: t.userBoundServiceAccount } : { icon: "ti-robot" };
    case "object":
      return { icon: "ti-robot", label: t.resourceBoundServiceAccount };
    case "code":
      return { icon: "ti-code", label: t.codeServiceAccount };
    default:
      return { icon: "ti-key" };
  }
};

/**
 * What a service account is, for the line under its name: in the words of the server, such as "Agent", or else by whose it
 * is. An account of Code has a line of its own in each list, so this only names whose it is.
 */
export const serviceAccountWord = (account: AccountOwner & { serviceAccountDescription?: string }, t: Words): string | undefined =>
  (!isCodeAccount(account) && account.serviceAccountDescription) || serviceAccountKindDisplay(account, t).label;
