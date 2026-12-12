import type { AccessSubject, PermissionLevel, User } from "@k2b/cloud/contracts";
import { createPermissionContext, err, fail, hasPermission, ok, type RequestAuthority, type Result } from "@k2b/cloud/server";
import { serviceAccountUsesOwnGrants } from "@k2b/cloud/services";

const VENUE_APP_ID = "venue";
const VENUE_RESOURCE_TYPE = "venue";

export const venuePermissions = (authority: RequestAuthority, signal?: AbortSignal) => ({
  ...createPermissionContext(authority, { signal }),
  inTransaction: (db: typeof import("@k2b/cloud").sql) => createPermissionContext(authority, { signal, db }),
});
export type VenuePermissions = ReturnType<typeof venuePermissions>;

export type VenueAccessScope = {
  permissions: VenuePermissions;
  user: User | null;
  subject: AccessSubject;
  serviceAccountResourceId: string | null;
  serviceAccountScopes: string[];
};

export const permissionFromVenueScopes = (scopes: string[] | undefined): PermissionLevel => {
  if (scopes?.includes("admin")) return "admin";
  if (scopes?.includes("write")) return "write";
  if (scopes?.includes("read")) return "read";
  return "none";
};

/**
 * Resolves who a request acts as. A user-delegated key acts as its user; a
 * standalone or agent account reads through its own grants and a
 * resource-bound key only through its bound venue. Both are capped by their
 * credential scopes.
 */
export const venueAccessScopeFor = (authority: RequestAuthority, signal?: AbortSignal): Result<VenueAccessScope> => {
  const { actor, accessSubject: subject } = authority;
  const permissions = venuePermissions(authority, signal);
  const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
  if (actor.kind !== "service_account" || actor.serviceAccount.kind === "user_delegated") {
    return ok({ permissions, user, subject, serviceAccountResourceId: null, serviceAccountScopes: [] });
  }

  if (serviceAccountUsesOwnGrants(actor.serviceAccount.kind)) {
    if (
      subject.type !== "service_account" ||
      subject.serviceAccountId !== actor.serviceAccount.id ||
      !hasPermission(permissionFromVenueScopes(actor.scopes), "read")
    ) {
      return fail(err.forbidden("Access denied"));
    }
    return ok({ permissions, user: null, subject, serviceAccountResourceId: null, serviceAccountScopes: actor.scopes });
  }

  const resourceId = actor.serviceAccount.resourceId;
  if (
    actor.serviceAccount.appId !== VENUE_APP_ID ||
    actor.serviceAccount.resourceType !== VENUE_RESOURCE_TYPE ||
    !resourceId ||
    !hasPermission(permissionFromVenueScopes(actor.scopes), "read")
  ) {
    return fail(err.forbidden("Access denied"));
  }

  return ok({ permissions, user, subject, serviceAccountResourceId: resourceId, serviceAccountScopes: actor.scopes });
};
