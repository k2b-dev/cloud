import type { AccessSubject, PermissionLevel } from "@k2b/cloud/contracts";
import {
  actorCredentialScopeCeiling,
  createPermissionContext,
  err,
  fail,
  hasPermission,
  ok,
  type RequestAuthority,
  type Result,
} from "@k2b/cloud/server";

export const venuePermissions = (authority: RequestAuthority, signal?: AbortSignal) => ({
  ...createPermissionContext(authority, { signal }),
  inTransaction: (db: typeof import("@k2b/cloud").sql) => createPermissionContext(authority, { signal, db }),
});
export type VenuePermissions = ReturnType<typeof venuePermissions>;

export type VenueAccessScope = {
  permissions: VenuePermissions;
  subject: AccessSubject;
  credentialCeiling: PermissionLevel;
};

/**
 * Whose access decides about a request, and the limit of its sign-in. The access of a venue says what a person or a
 * service account may do there, whoever the account belongs to. A service account with rights of its own whose sign-in may
 * not even read gets nothing, also not what is public.
 */
export const venueAccessScopeFor = (authority: RequestAuthority, signal?: AbortSignal): Result<VenueAccessScope> => {
  const { accessSubject: subject } = authority;
  const credentialCeiling = actorCredentialScopeCeiling(authority, null);
  if (subject.type === "service_account" && !hasPermission(credentialCeiling, "read")) return fail(err.forbidden("Access denied"));
  return ok({ permissions: venuePermissions(authority, signal), subject, credentialCeiling });
};
