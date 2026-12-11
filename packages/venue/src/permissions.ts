import { sql } from "@k2b/cloud";
import { err, fail, ok, requirePermission, resolvePermissionSet } from "@k2b/cloud/server";
import { permissionFromVenueScopes, type VenueAccessScope } from "./access-control";
import { resolvePublicId } from "./service/public-resources";

/** Entry adapter: scope must come from venueAccessScopeFor; resolve address, boundary and grants once. */
export const resolveVenuePermissions = async (publicId: string, scope: VenueAccessScope) => {
  const id = await resolvePublicId("venues", publicId);
  if (!id) return fail(err.notFound("Venue"));
  if (scope.serviceAccountResourceId && scope.serviceAccountResourceId !== id) return fail(err.forbidden("Access denied"));
  const resolved = await resolvePermissionSet(
    {
      accessSubject: scope.subject,
      ceiling: scope.subject.type === "service_account" ? permissionFromVenueScopes(scope.serviceAccountScopes) : "admin",
    },
    { venue: sql`SELECT access_id FROM venue.venue_access WHERE venue_id = ${id}::uuid` },
  );
  const allowed = requirePermission(resolved, "venue", "read", err.forbidden("You do not have access to this venue"));
  return allowed.ok ? ok({ id, permissions: resolved }) : allowed;
};
