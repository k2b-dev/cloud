import { sql } from "@k2b/cloud";
import { err, fail, grantRule, ok, type PermissionLevel } from "@k2b/cloud/server";
import type { VenueAccessScope } from "./access-control";
import { resolvePublicId } from "./service/public-resources";

export const venueRule = grantRule({
  name: "venue.venue",
  // An account of an object gets here what was shared with it. The platform keeps out the one with which an app signs in.
  binding: () => true,
  accessIds: (id) => sql`SELECT access_id FROM venue.venue_access WHERE venue_id = ${id}::uuid`,
});

export const venueDenied = () => err.forbidden("You do not have access to this venue");

/** Resolve the public address and check the access at the venue. With `none` the caller checks it later. */
export const resolveVenuePermissions = async (
  target: string | { id: string },
  scope: VenueAccessScope,
  minimum: PermissionLevel = "read",
) => {
  const id = typeof target === "string" ? await resolvePublicId("venues", target) : target.id;
  if (!id) return fail(err.notFound("Venue"));
  if (minimum !== "none") {
    const allowed = await scope.permissions.require(venueRule, id, minimum, venueDenied());
    if (!allowed.ok) return allowed;
  }
  return ok({ id, permissions: scope.permissions });
};
