import type { AccessEntry, ServiceAccountKind, ServiceAccountOwnerWord } from "../contracts/shared";
import type { accessMessages } from "./messages";

type Words = ReturnType<typeof accessMessages.resolve>["t"];

/** Whose account it is, as an entry says it. An app that was built before `serviceAccountOwner` sends only the kind. */
export type AccountOwner = { serviceAccountOwner?: ServiceAccountOwnerWord; serviceAccountKind?: ServiceAccountKind | null };
/** An account as a list knows it. `permission`: what its stored entry gives it now. */
export type AccountFacts = AccountOwner & Partial<Pick<AccessEntry, "serviceAccountOwnerName" | "permission">>;

const OWNER_OF_KIND: Record<ServiceAccountKind, ServiceAccountOwnerWord> = {
  standalone: "organization",
  agent: "organization",
  user_delegated: "person",
  resource_bound: "object",
  code: "code",
};

/** Only an account of a person with rights of its own has no kind, which its entry says with `null`. */
const ownerOfKind = (kind: ServiceAccountKind | null | undefined): ServiceAccountOwnerWord | undefined =>
  kind === null ? "person" : kind && OWNER_OF_KIND[kind];

/** The one place that reads both: the older kind counts only where `serviceAccountOwner` is missing. */
export const ownerWordOf = (account: AccountOwner): ServiceAccountOwnerWord | undefined =>
  account.serviceAccountOwner ?? ownerOfKind(account.serviceAccountKind);

/** An account as the directory finds it. A Core from before `serviceAccountOwner` sends only the kind. */
export const ownerOfFound = (found: { kind: ServiceAccountKind | null; serviceAccountOwner?: ServiceAccountOwnerWord }): AccountOwner => ({
  serviceAccountOwner: found.serviceAccountOwner,
  serviceAccountKind: found.kind,
});

/**
 * The service accounts that Code of an object or an app runs as. They never reach the search by name, only by their
 * handle.
 */
export const isCodeEntry = (account: AccountOwner): boolean => ownerWordOf(account) === "code";

/**
 * Accounts that get at most Edit. Whoever edits a Code would act with its right to manage, and the account of a person
 * never gets more than that person can take away again. The account of an object manages that one object only. An entry
 * does not name the object, so Manage is kept where the account has it, and given in the section of the object.
 * The server refuses all of them.
 */
export const cannotManage = (account: AccountFacts): boolean =>
  isCodeEntry(account) ||
  account.serviceAccountOwner === "person" ||
  account.serviceAccountOwnerName !== undefined ||
  (ownerWordOf(account) === "object" && account.permission !== "admin");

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
  switch (ownerWordOf(account)) {
    case "organization":
      return { icon: "ti-robot", label: t.organizationServiceAccount };
    case "person":
      // Only the older kind tells the account with all rights of its person. Without it, whose it is says enough.
      return account.serviceAccountKind === "user_delegated"
        ? { icon: "ti-user-key", label: t.userBoundServiceAccount }
        : { icon: "ti-robot" };
    case "object":
      return { icon: "ti-robot", label: t.resourceBoundServiceAccount };
    case "code":
      return { icon: "ti-code", label: t.codeServiceAccount };
    default:
      return { icon: "ti-key" };
  }
};
