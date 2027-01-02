import type { AccessEntry, ServiceAccountKind } from "../contracts/shared";
import type { accessMessages } from "./messages";

type Words = ReturnType<typeof accessMessages.resolve>["t"];

/** An account as a list knows it. `permission`: what its stored entry gives it now. */
export type AccountFacts = Pick<AccessEntry, "serviceAccountKind" | "serviceAccountOwnerName"> & Partial<Pick<AccessEntry, "permission">>;

/**
 * Accounts that get at most Edit. Whoever edits a Code would act with its right to manage, and the account of a person
 * never gets more than that person can take away again. The account of an object manages that one object only. An entry
 * does not name the object, so Manage is kept where the account has it, and given in the section of the object.
 * The server refuses all of them.
 */
export const cannotManage = (account: AccountFacts): boolean =>
  account.serviceAccountKind === "code" ||
  account.serviceAccountOwnerName !== undefined ||
  (account.serviceAccountKind === "resource_bound" && account.permission !== "admin");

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
 * The one icon and label for each service-account kind, shared by the
 * permission editor rows, the principal picker, and entity search so the same
 * account never appears under different names.
 *
 * Apps bundle their own copy of this mapping, so a kind added later by Core
 * falls back to the key icon without a label instead of breaking the list.
 */
export const serviceAccountKindDisplay = (kind: ServiceAccountKind | null, t: Words): { icon: string; label?: string } => {
  switch (kind) {
    // Both stored kinds of an account of the organization; one word, one icon.
    case "agent":
    case "standalone":
      return { icon: "ti-robot", label: t.organizationServiceAccount };
    case "user_delegated":
      return { icon: "ti-user-key", label: t.userBoundServiceAccount };
    case "resource_bound":
      return { icon: "ti-robot", label: t.resourceBoundServiceAccount };
    case "code":
      return { icon: "ti-code", label: t.codeServiceAccount };
    // the account of a person: whose it is says more than a kind
    case null:
      return { icon: "ti-robot" };
    default:
      return { icon: "ti-key" };
  }
};
