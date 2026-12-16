import { sql } from "@k2b/cloud";
import { err, fail, grantRule, ok, type PermissionLevel } from "@k2b/cloud/server";
import type { VenueAccessScope } from "./access-control";
import { resolvePublicId } from "./service/public-resources";

export const venueRule = grantRule({
  name: "venue.venue",
  binding: ({ actor }, id) =>
    actor.kind === "service_account" &&
    actor.serviceAccount.appId === "venue" &&
    actor.serviceAccount.resourceType === "venue" &&
    actor.serviceAccount.resourceId === id,
  accessIds: (id) => sql`SELECT access_id FROM venue.venue_access WHERE venue_id = ${id}::uuid`,
});

export const venueDenied = () => err.forbidden("You do not have access to this venue");

/** Resolve the public address and enforce the credential boundary even for public status. */
export const resolveVenuePermissions = async (
  target: string | { id: string },
  scope: VenueAccessScope,
  minimum: PermissionLevel = "read",
) => {
  const id = typeof target === "string" ? await resolvePublicId("venues", target) : target.id;
  if (!id) return fail(err.notFound("Venue"));
  if (scope.serviceAccountResourceId && scope.serviceAccountResourceId !== id) return fail(err.forbidden("Access denied"));
  if (minimum !== "none") {
    const allowed = await scope.permissions.require(venueRule, id, minimum, venueDenied());
    if (!allowed.ok) return allowed;
  }
  return ok({ id, permissions: scope.permissions });
};
