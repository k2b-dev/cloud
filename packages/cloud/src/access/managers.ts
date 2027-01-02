import type { PermissionLevel, Principal, ServiceAccount, ServiceAccountKind, ServiceAccountOwnerWord } from "../contracts/shared";
import { isOrganizationAccount, usesOwnerRights } from "./service-account-facts";
import { isCodeEntry, ownerWordOf } from "./service-account-kind";

/** The fields of an access entry that decide whether it manages its resource. */
export type ManagerCandidate = {
  principal: Principal;
  permission: PermissionLevel;
  /** What a list says, so that an access dialog can warn before it asks the server. */
  serviceAccountOwner?: ServiceAccountOwnerWord;
  /** Enough for an app that still reads the kind. */
  serviceAccountKind?: ServiceAccountKind | null;
  /** Who owns the account and who looks after it. Decides before the other two; all give the same answer. */
  serviceAccountFacts?: Pick<ServiceAccount, "owner" | "managedBy">;
};

/**
 * Whether an entry keeps its resource manageable: `admin` for a user, a group,
 * all signed-in people, or a service account of the organization that was created
 * by hand. Public access never counts, and neither do accounts of a person, an
 * object, an app or a Code: they disappear with their owner without passing the
 * resource's rules.
 */
export const isManagerEntry = (entry: ManagerCandidate): boolean => {
  if (entry.permission !== "admin") return false;
  switch (entry.principal.type) {
    case "user":
    case "group":
    case "authenticated":
      return true;
    case "service_account":
      // The facts of an account whose Code is gone long ago look like those of the organization. What a list says does not.
      if (isCodeEntry(entry)) return false;
      return entry.serviceAccountFacts ? isOrganizationAccount(entry.serviceAccountFacts) : ownerWordOf(entry) === "organization";
    case "public":
      return false;
  }
};

/** Whether a change from `before` to `after` takes a resource from at least one manager to none. */
export const removesLastManager = (before: readonly ManagerCandidate[], after: readonly ManagerCandidate[]): boolean =>
  before.some(isManagerEntry) && !after.some(isManagerEntry);

/**
 * Whether the caller may create something at the top of an app and so become its first manager: people, also through a
 * key with all their rights, and accounts of the organization that were created by hand. The account of an object, an
 * app or a Code may not, because it cannot stay a manager.
 */
export const canBecomeFirstManager = (actor: { kind: "user" } | { kind: "service_account"; serviceAccount: ServiceAccount }): boolean =>
  actor.kind === "user" || usesOwnerRights(actor.serviceAccount) || isOrganizationAccount(actor.serviceAccount);
