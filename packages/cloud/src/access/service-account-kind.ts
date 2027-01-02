import type { AccessEntry, ServiceAccountKind } from "../contracts/shared";
import type { accessMessages } from "./messages";

/**
 * The one icon and label for each service-account kind, shared by the
 * permission editor rows, the principal picker, and entity search so the same
 * account never appears under different names.
 *
 * Apps bundle their own copy of this mapping, so a kind added later by Core
 * falls back to the key icon without a label instead of breaking the list.
 */
export const serviceAccountKindDisplay = (
  kind: ServiceAccountKind | null,
  t: ReturnType<typeof accessMessages.resolve>["t"],
): { icon: string; label?: string } => {
  switch (kind) {
    // Both stored kinds of an account of the organization; one word, one icon.
    case "agent":
    case "standalone":
      return { icon: "ti-robot", label: t.organizationServiceAccount };
    case "user_delegated":
      return { icon: "ti-user-key", label: t.userBoundServiceAccount };
    case "resource_bound":
      return { icon: "ti-key", label: t.resourceBoundServiceAccount };
    case "code":
      return { icon: "ti-code", label: t.codeServiceAccount };
    default:
      return { icon: "ti-key" };
  }
};

/** What the server says about a service account that a list shows. It decides nothing about rights. */
type ShownServiceAccount = Pick<AccessEntry, "serviceAccountKind" | "serviceAccountDescription" | "serviceAccountManagedByApp">;

/**
 * What a service account is, for the line under its name: in the words of the server, such as "Agent", or else by its
 * kind. An account of Code has a line of its own in each list, so this only names its kind.
 */
export const serviceAccountWord = (account: ShownServiceAccount, t: ReturnType<typeof accessMessages.resolve>["t"]): string | undefined =>
  (account.serviceAccountKind !== "code" && account.serviceAccountDescription) ||
  (account.serviceAccountKind && serviceAccountKindDisplay(account.serviceAccountKind, t).label) ||
  undefined;

/**
 * The server never gives this account "Manage", so no list offers it: whoever edits Code would act with that right, and an
 * account that an app looks after disappears without the rules for the last manager.
 */
export const serviceAccountNeverManages = (account: ShownServiceAccount): boolean =>
  account.serviceAccountKind === "code" || account.serviceAccountManagedByApp === true;
