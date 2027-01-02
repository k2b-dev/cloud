import { sql } from "@k2b/cloud";
import {
  type AccessEntry,
  type AccessSubject,
  createAccess,
  deleteAccess,
  ok,
  type PermissionLevel,
  type Principal,
  renewAccess,
} from "@k2b/cloud/server";
import type { TransactionSQL } from "bun";

/** The venue as the rest of Cloud names it, with its public ID. Its service accounts carry this ID. */
export const venueRef = (shortId: string) => ({ type: "venue.venue", id: shortId });

/** Every entry that applies to a venue. Nothing passes entries down to it. */
const resourceAccessOf = (venueId: string) => ({
  own: sql`SELECT access_id FROM venue.venue_access WHERE venue_id = ${venueId}::uuid`,
  inherited: null,
});

/**
 * Every entry for somebody else than the creator of a venue comes from here. `requestedBy` is who adds it, because only its
 * owner adds the service account of a person, and null if the recipient is an account of the venue itself. `resting` is the entry of a person's service
 * account that does not count now: it gets a new basis instead of a second entry beside it.
 */
export const giveAccess = async (
  tx: TransactionSQL,
  venue: { id: string; shortId: string },
  principal: Principal,
  permission: PermissionLevel,
  requestedBy: AccessSubject | null,
  resting?: Pick<AccessEntry, "id">,
) => {
  const ownAccount = { resourceAccess: resourceAccessOf(venue.id), requestedBy };
  if (resting) {
    const renewed = await renewAccess({ id: resting.id, permission, ...ownAccount }, tx);
    return renewed.ok ? ok({ id: resting.id }) : renewed;
  }
  const created = await createAccess({ principal, permission, ...ownAccount, object: venueRef(venue.shortId) }, tx);
  if (created.ok) await tx`INSERT INTO venue.venue_access (venue_id, access_id) VALUES (${venue.id}::uuid, ${created.data.id}::uuid)`;
  return created;
};

/** Removes every entry of a venue that is deleted. An entry that rests on another one can be gone with it already. */
export const removeAllAccess = async (tx: TransactionSQL, venueId: string): Promise<void> => {
  const entries = await tx<{ id: string }[]>`SELECT access_id AS id FROM venue.venue_access WHERE venue_id = ${venueId}::uuid`;
  for (const entry of entries) await deleteAccess(entry, tx);
};
