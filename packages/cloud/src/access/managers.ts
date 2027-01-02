import type { PermissionLevel, Principal, ServiceAccount, ServiceAccountOwnerWord } from "../contracts/shared";
import { isOrganizationAccount, usesOwnerRights } from "./service-account-facts";

/** The fields of an access entry that decide whether it manages its resource. */
export type ManagerCandidate = {
  principal: Principal;
  permission: PermissionLevel;
  /**
   * What a list says, so that an access dialog can warn before it asks the server. Also pass it beside the facts: only this
   * word still says that an account belonged to a Code that is gone.
   */
  serviceAccountOwner?: ServiceAccountOwnerWord;
  /** An app looks after the account, such as that of a shared agent. The word alone calls it one of the organization. */
  serviceAccountManagedByApp?: true;
  /** Who owns the account and who looks after it. Decides before the word; both give the same answer. */
  serviceAccountFacts?: Required<Pick<ServiceAccount, "owner" | "managedBy">>;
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
      if (entry.serviceAccountManagedByApp) return false;
      return entry.serviceAccountFacts
        ? entry.serviceAccountOwner !== "code" && isOrganizationAccount(entry.serviceAccountFacts)
        : entry.serviceAccountOwner === "organization";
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
