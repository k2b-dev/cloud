import { type ObjectServiceAccountLevel, type ObjectServiceAccountsDeclaration, takeOverServiceAccounts } from "@k2b/cloud";
import type { CapabilityDefinitions } from "@k2b/cloud/contracts";
import { createAccess, deleteAccess, ok, type PermissionLevel, type RequestAuthority, updateAccess } from "@k2b/cloud/server";
import { toPgTextArray } from "@k2b/cloud/services";
import type { TransactionSQL } from "bun";
import { baseLevel, requireBaseActive, SENDING_SCOPES, scopeFromAuthority } from "./access-control";
import { resourceAccessOf } from "./base-management";

type LockedObject = { id: string; shortId: string };

/** The answer for an object of this base: the level first, so a stranger does not learn that the base is busy. */
const authorityAt = async (tx: TransactionSQL, baseId: string, objectId: string, authority: RequestAuthority) => {
  const scope = scopeFromAuthority(authority);
  if (!scope.ok) return scope;
  const level: PermissionLevel = await baseLevel(baseId, scope.data, tx);
  if (level !== "none") {
    const active = await requireBaseActive(baseId, tx);
    if (!active.ok) return active;
  }
  return ok({ id: objectId, level });
};

/** An account can have more than one entry, so whoever changes or ends its access handles all of them. */
const accountEntries = async (tx: TransactionSQL, shortId: string, serviceAccountId: string) => {
  const [base] = await tx<LockedObject[]>`SELECT id, short_id AS "shortId" FROM pulse.bases WHERE short_id = ${shortId}`;
  if (!base) throw new Error("The Pulse base of this service account is missing");
  const entries = await tx<{ id: string }[]>`
    SELECT a.id FROM pulse.base_access ba JOIN auth.access a ON a.id = ba.access_id
    WHERE ba.base_id = ${base.id}::uuid AND a.service_account_id = ${serviceAccountId}::uuid ORDER BY a.id`;
  return { base, entries };
};
const removeEntries = async (tx: TransactionSQL, entries: { id: string }[]) => {
  for (const entry of entries) {
    const removed = await deleteAccess(entry, tx);
    if (!removed.ok) return removed;
  }
  return ok();
};

/** The service accounts of a base. Their access stands beside that of people, so one list says who may do what. */
export const baseServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write", "admin"],
  authorize: async (tx, { id }, { authority }) => {
    const [base] = await tx<(LockedObject & { ending: boolean })[]>`
      SELECT id, short_id AS "shortId", deletion_started_at IS NOT NULL AS ending FROM pulse.bases WHERE short_id = ${id} FOR UPDATE`;
    if (!base || base.ending) return ok(null);
    return authorityAt(tx, base.id, base.shortId, authority);
  },
  grants: {
    read: (tx, { id }, serviceAccountIds) =>
      tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
        SELECT DISTINCT ON (a.service_account_id) a.service_account_id AS "serviceAccountId", a.permission AS level
        FROM pulse.bases b JOIN pulse.base_access ba ON ba.base_id = b.id JOIN auth.access a ON a.id = ba.access_id
        WHERE b.short_id = ${id} AND a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'
        ORDER BY a.service_account_id, CASE a.permission WHEN 'admin' THEN 0 WHEN 'write' THEN 1 ELSE 2 END`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const {
        base,
        entries: [entry, ...further],
      } = await accountEntries(tx, id, serviceAccountId);
      const removed = await removeEntries(tx, further);
      if (!removed.ok) return removed;
      if (entry) return updateAccess({ id: entry.id, permission: level, object: ref }, tx);
      const created = await createAccess(
        {
          principal: { type: "service_account", serviceAccountId },
          permission: level,
          resourceAccess: resourceAccessOf(base.id),
          requestedBy: null,
          object: ref,
        },
        tx,
      );
      if (created.ok) await tx`INSERT INTO pulse.base_access (base_id, access_id) VALUES (${base.id}::uuid, ${created.data.id}::uuid)`;
      return created;
    },
    remove: async (tx, { id }, serviceAccountId) => removeEntries(tx, (await accountEntries(tx, id, serviceAccountId)).entries),
  },
};

/**
 * The service accounts of an HTTP source. Belonging to the source is their whole right: they send to it and read nothing,
 * so there is one level and no entry of access. Who manages the base manages them.
 */
export const sourceServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["write"],
  authorize: async (tx, { id }, { authority }) => {
    const [found] = await tx<{ baseId: string }[]>`SELECT base_id AS "baseId" FROM pulse.sources WHERE short_id = ${id}`;
    if (!found) return ok(null);
    // The base first, as every other change of a source does. The deletion of either waits for these locks.
    const [base] = await tx<{ ending: boolean }[]>`
      SELECT deletion_started_at IS NOT NULL AS ending FROM pulse.bases WHERE id = ${found.baseId}::uuid FOR SHARE`;
    if (!base || base.ending) return ok(null);
    const [source] = await tx<LockedObject[]>`
      SELECT id, short_id AS "shortId" FROM pulse.sources WHERE short_id = ${id} AND NOT deleted AND kind = 'http_ingest' FOR SHARE`;
    return source ? authorityAt(tx, found.baseId, source.shortId, authority) : ok(null);
  },
};

/** `migrate()` removes the accounts of older schemas. Every other one stores the public ID, so it names the same object today, or none. */
const today = (ids: readonly string[], found: readonly { shortId: string }[]) => {
  const known = new Set(found.map(({ shortId }) => shortId));
  return ids.map((id) => ({ before: id, id: known.has(id) ? id : null }));
};

/** Turns the API keys that Pulse made itself into service accounts of their base or source. Both in the same start. */
export const takeOverPulseAccounts = async (capabilities: CapabilityDefinitions): Promise<void> => {
  await takeOverServiceAccounts(capabilities, "base", {
    type: "pulse_base",
    objects: async (tx, ids) =>
      today(
        ids,
        await tx<LockedObject[]>`
          SELECT id, short_id AS "shortId" FROM pulse.bases
          WHERE short_id = ANY(${toPgTextArray([...ids])}::text[]) AND deletion_started_at IS NULL ORDER BY id FOR SHARE`,
      ),
  });
  await takeOverServiceAccounts(capabilities, "source", {
    type: "pulse_source",
    // The scopes that let a key send until now. Every other key could not send, and ends.
    scopes: Object.fromEntries(SENDING_SCOPES.map((scope) => [scope, "write"] as const)),
    objects: async (tx, ids) => {
      const names = toPgTextArray([...ids]);
      // The base first, and its state again after the wait for it.
      const bases = await tx<{ id: string }[]>`
        SELECT id FROM pulse.bases WHERE deletion_started_at IS NULL
          AND id IN (SELECT base_id FROM pulse.sources WHERE short_id = ANY(${names}::text[])) ORDER BY id FOR SHARE`;
      const sources = await tx<(LockedObject & { baseId: string })[]>`
        SELECT id, short_id AS "shortId", base_id AS "baseId" FROM pulse.sources
        WHERE short_id = ANY(${names}::text[]) AND NOT deleted AND kind = 'http_ingest' ORDER BY id FOR SHARE`;
      const there = new Set(bases.map(({ id }) => id));
      return today(
        ids,
        sources.filter(({ baseId }) => there.has(baseId)),
      );
    },
  });
};
