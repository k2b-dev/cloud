import { type ObjectServiceAccountLevel, type ObjectServiceAccountsDeclaration, takeOverServiceAccounts } from "@k2b/cloud";
import type { CapabilityDefinitions } from "@k2b/cloud/contracts";
import { deleteAccess, ok, updateAccess } from "@k2b/cloud/server";
import { toPgTextArray } from "@k2b/cloud/services";
import type { TransactionSQL } from "bun";
import { venuePermissions } from "../access-control";
import { venueRule } from "../permissions";
import { giveAccess } from "./access-entries";

/** An account can have more than one entry from before, so whoever changes or ends its access handles all of them. */
const accountEntries = async (tx: TransactionSQL, shortId: string, serviceAccountId: string) => {
  const [venue] = await tx<{ id: string }[]>`SELECT id FROM venue.venues WHERE short_id = ${shortId}`;
  if (!venue) throw new Error("The venue of this service account is missing");
  const entries = await tx<{ id: string }[]>`
    SELECT a.id FROM venue.venue_access va JOIN auth.access a ON a.id = va.access_id
    WHERE va.venue_id = ${venue.id}::uuid AND a.service_account_id = ${serviceAccountId}::uuid ORDER BY a.id`;
  return { venue, entries };
};
const removeEntries = async (tx: TransactionSQL, entries: { id: string }[]) => {
  for (const entry of entries) {
    const removed = await deleteAccess(entry, tx);
    if (!removed.ok) return removed;
  }
  return ok();
};

/** The service accounts of a venue. Their access stands beside that of people, so one list says who may do what. */
export const venueServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write", "admin"],
  authorize: async (tx, { id }, { authority }) => {
    const [venue] = await tx<{ id: string; short_id: string }[]>`
      SELECT id, short_id FROM venue.venues WHERE short_id = ${id} FOR UPDATE`;
    if (!venue) return ok(null);
    return ok({ id: venue.short_id, level: await venuePermissions(authority).inTransaction(tx).level(venueRule, venue.id) });
  },
  grants: {
    read: (tx, { id }, serviceAccountIds) =>
      tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
        SELECT DISTINCT ON (a.service_account_id) a.service_account_id AS "serviceAccountId", a.permission AS level
        FROM venue.venues v JOIN venue.venue_access va ON va.venue_id = v.id JOIN auth.access a ON a.id = va.access_id
        WHERE v.short_id = ${id} AND a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'
        ORDER BY a.service_account_id, CASE a.permission WHEN 'admin' THEN 0 WHEN 'write' THEN 1 ELSE 2 END`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const {
        venue,
        entries: [entry, ...further],
      } = await accountEntries(tx, id, serviceAccountId);
      if (!entry) return giveAccess(tx, { id: venue.id, shortId: id }, { type: "service_account", serviceAccountId }, level, null);
      const removed = await removeEntries(tx, further);
      return removed.ok ? updateAccess({ id: entry.id, permission: level, object: ref }, tx) : removed;
    },
    remove: async (tx, { id }, serviceAccountId) => removeEntries(tx, (await accountEntries(tx, id, serviceAccountId)).entries),
  },
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** An internal ID in capitals is the same ID. In a public ID they make another one. */
const asInTable = (id: string) => (UUID.test(id) ? id.toLowerCase() : id);

/** Gives every API key that Venue created itself an account of its own. Those accounts carry the internal ID of the venue. */
export const takeOverVenueAccounts = (capabilities: CapabilityDefinitions): Promise<void> =>
  takeOverServiceAccounts(capabilities, "venue", {
    type: "venue",
    objects: async (tx, ids) => {
      const known = toPgTextArray(ids.map(asInTable));
      const venues = await tx<{ id: string; short_id: string }[]>`
        SELECT id, short_id FROM venue.venues WHERE id::text = ANY(${known}::text[]) OR short_id = ANY(${known}::text[])
        ORDER BY id FOR SHARE`;
      const today = new Map(venues.flatMap((venue) => [[venue.id, venue.short_id] as const, [venue.short_id, venue.short_id] as const]));
      return ids.map((before) => ({ before, id: today.get(asInTable(before)) ?? null }));
    },
  });
