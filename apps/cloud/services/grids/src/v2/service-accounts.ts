import type { ObjectServiceAccountLevel, ObjectServiceAccountsDeclaration } from "@k2b/cloud";
import { createAccess, deleteAccess, ok, updateAccess } from "@k2b/cloud/server";
import type { TransactionSQL } from "bun";
import { z } from "zod";
import { baseCaller, requireBase } from "./access";
import { gridsLive, gridsLiveKey } from "./live";

/** An account can have more than one entry at a base, so whoever changes or ends its access handles all of them. */
const entriesOf = (tx: TransactionSQL, baseId: string, serviceAccountId: string) => tx<{ id: string }[]>`
  SELECT a.id FROM grids.base_access ba JOIN auth.access a ON a.id = ba.access_id
  WHERE ba.base_id = ${baseId}::uuid AND a.service_account_id = ${serviceAccountId}::uuid ORDER BY a.id`;

const removeEntries = async (tx: TransactionSQL, entries: { id: string }[]) => {
  for (const entry of entries) {
    const removed = await deleteAccess(entry, tx);
    if (!removed.ok) return removed;
  }
  return ok();
};

/** Open live screens check their viewers again, as after every other change of who may open a base. */
const accessChanged = (tx: TransactionSQL, baseId: string) => gridsLive.publish(tx, { key: gridsLiveKey.base(baseId), access: true });

/**
 * The service accounts of a base. Their access stands in the list of the base itself, so one list says who may do what.
 * They end with the base; while it is in the trash, `requireBase()` does not admit them.
 */
export const baseServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write", "admin"],
  authorize: async (tx, { id }, { authority, locale }) => {
    if (!z.uuid().safeParse(id).success) return ok(null);
    const [base] = await tx<{ id: string }[]>`SELECT id FROM grids.bases WHERE id = ${id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!base) return ok(null);
    const admitted = await requireBase(base.id, { ...baseCaller(authority), locale }, "admin", tx);
    return ok({ id: base.id, level: admitted?.permission ?? "none" });
  },
  grants: {
    read: (tx, { id }, serviceAccountIds) => tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
      SELECT DISTINCT ON (a.service_account_id) a.service_account_id AS "serviceAccountId", a.permission AS level
      FROM grids.base_access ba JOIN auth.access a ON a.id = ba.access_id
      WHERE ba.base_id = ${id}::uuid AND a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'
      ORDER BY a.service_account_id, CASE a.permission WHEN 'admin' THEN 0 WHEN 'write' THEN 1 ELSE 2 END`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const [entry, ...further] = await entriesOf(tx, id, serviceAccountId);
      if (!entry) {
        const created = await createAccess(
          { principal: { type: "service_account", serviceAccountId }, permission: level, object: ref },
          tx,
        );
        if (created.ok) await tx`INSERT INTO grids.base_access (base_id, access_id) VALUES (${id}::uuid, ${created.data.id}::uuid)`;
        return created;
      }
      const removed = await removeEntries(tx, further);
      if (!removed.ok) return removed;
      const updated = await updateAccess({ id: entry.id, permission: level, object: ref }, tx);
      if (updated.ok) await accessChanged(tx, id);
      return updated;
    },
    remove: async (tx, { id }, serviceAccountId) => {
      const removed = await removeEntries(tx, await entriesOf(tx, id, serviceAccountId));
      if (removed.ok) await accessChanged(tx, id);
      return removed;
    },
  },
};
