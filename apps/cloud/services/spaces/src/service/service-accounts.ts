import { type ObjectServiceAccountLevel, type ObjectServiceAccountsDeclaration, takeOverServiceAccounts } from "@k2b/cloud";
import type { CapabilityDefinitions } from "@k2b/cloud/contracts";
import { createAccess, deleteAccess, ok, updateAccess } from "@k2b/cloud/server";
import { toPgTextArray } from "@k2b/cloud/services";
import type { TransactionSQL } from "bun";
import { SPACE_RESOURCE_TYPE, spacePermissions, spaceRule } from "../permissions";
import { publishSpaceChange } from "./live";

type SpaceRow = { id: string; shortId: string };

/** An account can have more than one entry from before, so whoever changes or ends its access handles all of them. */
const accountEntries = async (tx: TransactionSQL, shortId: string, serviceAccountId: string) => {
  // `authorize` or the takeover has locked the Space in this transaction.
  const [space] = await tx<SpaceRow[]>`SELECT id, short_id AS "shortId" FROM spaces.spaces WHERE short_id = ${shortId}`;
  if (!space) throw new Error("The Space of this service account is missing");
  const entries = await tx<{ id: string }[]>`
    SELECT a.id FROM spaces.space_access sa JOIN auth.access a ON a.id = sa.access_id
    WHERE sa.space_id = ${space.id}::uuid AND a.service_account_id = ${serviceAccountId}::uuid ORDER BY a.id`;
  return { space, entries };
};

const removeEntries = async (tx: TransactionSQL, entries: readonly { id: string }[]) => {
  for (const entry of entries) {
    const removed = await deleteAccess(entry, tx);
    if (!removed.ok) return removed;
  }
  return ok();
};

/** The service accounts of a Space. Their access stands beside that of people, so one list says who may do what. */
export const spaceServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write", "admin"],
  authorize: async (tx, { id }, { authority }) => {
    const [space] = await tx<SpaceRow[]>`SELECT id, short_id AS "shortId" FROM spaces.spaces WHERE short_id = ${id} FOR UPDATE`;
    return ok(space ? { id: space.shortId, level: await spacePermissions(authority, { db: tx }).level(spaceRule, space.id) } : null);
  },
  grants: {
    read: (tx, { id }, serviceAccountIds) =>
      tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
        SELECT DISTINCT ON (a.service_account_id) a.service_account_id AS "serviceAccountId", a.permission AS level
        FROM spaces.spaces s JOIN spaces.space_access sa ON sa.space_id = s.id JOIN auth.access a ON a.id = sa.access_id
        WHERE s.short_id = ${id} AND a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'
        ORDER BY a.service_account_id, CASE a.permission WHEN 'admin' THEN 0 WHEN 'write' THEN 1 ELSE 2 END`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const {
        space,
        entries: [entry, ...further],
      } = await accountEntries(tx, id, serviceAccountId);
      const removed = await removeEntries(tx, further);
      if (!removed.ok) return removed;
      const access = { permission: level, object: ref };
      if (entry) {
        const updated = await updateAccess({ id: entry.id, ...access }, tx);
        if (!updated.ok) return updated;
      } else {
        const created = await createAccess({ principal: { type: "service_account", serviceAccountId }, ...access }, tx);
        if (!created.ok) return created;
        await tx`INSERT INTO spaces.space_access (space_id, access_id) VALUES (${space.id}::uuid, ${created.data.id}::uuid)`;
      }
      await publishSpaceChange(tx, { type: "access.changed", spaceId: space.id });
      return ok();
    },
    remove: async (tx, { id }, serviceAccountId) => {
      const { space, entries } = await accountEntries(tx, id, serviceAccountId);
      const removed = await removeEntries(tx, entries);
      if (removed.ok && entries.length > 0) await publishSpaceChange(tx, { type: "access.changed", spaceId: space.id });
      return removed;
    },
  },
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** An internal ID in capitals is the same ID. In a public ID they make another one. */
const asInTable = (id: string) => (UUID.test(id) ? id.toLowerCase() : id);

/** Gives every API key that Spaces made itself an account of its own at its Space. The old accounts carry its internal ID. */
export const takeOverSpaceAccounts = (capabilities: CapabilityDefinitions): Promise<void> =>
  takeOverServiceAccounts(capabilities, SPACE_RESOURCE_TYPE, {
    type: SPACE_RESOURCE_TYPE,
    objects: async (tx, ids) => {
      const known = toPgTextArray(ids.map(asInTable));
      const spaces = await tx<SpaceRow[]>`
        SELECT id, short_id AS "shortId" FROM spaces.spaces WHERE id::text = ANY(${known}::text[]) OR short_id = ANY(${known}::text[])
        ORDER BY id FOR SHARE`;
      const today = new Map(spaces.flatMap(({ id, shortId }) => [[id, shortId] as const, [shortId, shortId] as const]));
      return ids.map((before) => ({ before, id: today.get(asInTable(before)) ?? null }));
    },
  });
