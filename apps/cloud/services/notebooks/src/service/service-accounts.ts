import {
  type ObjectServiceAccountLevel,
  type ObjectServiceAccountsDeclaration,
  type ServiceAccountObject,
  takeOverServiceAccounts,
} from "@k2b/cloud";
import type { CapabilityDefinitions } from "@k2b/cloud/contracts";
import { createAccess, deleteAccess, ok, updateAccess } from "@k2b/cloud/server";
import { toPgTextArray } from "@k2b/cloud/services";
import type { TransactionSQL } from "bun";
import { NOTEBOOKS_APP_ID, sharingLevel } from "./access";
import { invalidated } from "./workspace-events";

/** `authorize` has locked the notebook under this public ID in the same transaction. */
const lockedNotebook = async (tx: TransactionSQL, { id }: ServiceAccountObject) => {
  const [notebook] = await tx<{ id: string }[]>`SELECT id FROM notebooks.notebooks WHERE short_id = ${id}`;
  if (!notebook) throw new Error("The notebook of this service account is missing");
  return notebook;
};

/** An account can have more than one entry from before, so whoever changes or ends its access handles all of them. */
const entriesOf = (tx: TransactionSQL, notebookId: string, serviceAccountId: string) =>
  tx<{ id: string }[]>`
    SELECT a.id FROM notebooks.notebook_access na JOIN auth.access a ON a.id = na.access_id
    WHERE na.notebook_id = ${notebookId}::uuid AND a.service_account_id = ${serviceAccountId}::uuid ORDER BY a.id`;

const removeEntries = async (tx: TransactionSQL, entries: readonly { id: string }[]) => {
  for (const entry of entries) {
    const removed = await deleteAccess(entry, tx);
    if (!removed.ok) return removed;
  }
  return ok();
};

/** Open pages of the notebook load again who may use it. */
const accessChanged = (tx: TransactionSQL, notebookId: string) =>
  invalidated({ notebookId, reason: "permissions", scopes: ["permissions"] }, tx);

/** The service accounts of a notebook. Their access stands beside that of people, so one list says who may do what. */
export const notebookServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write", "admin"],
  authorize: async (tx, { id }, { authority }) => {
    const [notebook] = await tx<{ id: string; short_id: string }[]>`
      SELECT id, short_id FROM notebooks.notebooks WHERE short_id = ${id} FOR UPDATE`;
    return ok(notebook ? { id: notebook.short_id, level: await sharingLevel(notebook.id, authority, tx) } : null);
  },
  grants: {
    read: (tx, { id }, serviceAccountIds) =>
      tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
        SELECT DISTINCT ON (a.service_account_id) a.service_account_id AS "serviceAccountId", a.permission AS level
        FROM notebooks.notebooks n JOIN notebooks.notebook_access na ON na.notebook_id = n.id JOIN auth.access a ON a.id = na.access_id
        WHERE n.short_id = ${id} AND a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'
        ORDER BY a.service_account_id, CASE a.permission WHEN 'admin' THEN 0 WHEN 'write' THEN 1 ELSE 2 END`,
    write: async (tx, object, { serviceAccountId, level }) => {
      const notebook = await lockedNotebook(tx, object);
      const [entry, ...further] = await entriesOf(tx, notebook.id, serviceAccountId);
      const removed = await removeEntries(tx, further);
      if (!removed.ok) return removed;
      const access = { permission: level, object: object.ref };
      if (entry) {
        const updated = await updateAccess({ id: entry.id, ...access }, tx);
        if (!updated.ok) return updated;
      } else {
        const created = await createAccess({ principal: { type: "service_account", serviceAccountId }, ...access }, tx);
        if (!created.ok) return created;
        await tx`INSERT INTO notebooks.notebook_access (notebook_id, access_id) VALUES (${notebook.id}::uuid, ${created.data.id}::uuid)`;
      }
      await accessChanged(tx, notebook.id);
      return ok();
    },
    remove: async (tx, object, serviceAccountId) => {
      const notebook = await lockedNotebook(tx, object);
      const entries = await entriesOf(tx, notebook.id, serviceAccountId);
      const removed = await removeEntries(tx, entries);
      if (removed.ok && entries.length > 0) await accessChanged(tx, notebook.id);
      return removed;
    },
  },
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** An internal ID in capitals is the same ID. In a public ID they make another one. */
const asInTable = (id: string) => (UUID.test(id) ? id.toLowerCase() : id);

/**
 * Gives every old API key that still works an account of its own. An old account is one from before Cloud made the accounts
 * of a notebook: it carries the internal ID of the notebook, or the public one.
 */
export const takeOverNotebookAccounts = (capabilities: CapabilityDefinitions): Promise<void> =>
  takeOverServiceAccounts(capabilities, "notebook", {
    type: "notebook",
    // Notebooks counted these scopes, too.
    scopes: {
      [`${NOTEBOOKS_APP_ID}:read`]: "read",
      [`${NOTEBOOKS_APP_ID}:write`]: "write",
      [`${NOTEBOOKS_APP_ID}:admin`]: "admin",
      [`${NOTEBOOKS_APP_ID}:*`]: "admin",
    },
    objects: async (tx, ids) => {
      const known = toPgTextArray(ids.map(asInTable));
      const notebooks = await tx<{ id: string; short_id: string }[]>`
        SELECT id, short_id FROM notebooks.notebooks WHERE id::text = ANY(${known}::text[]) OR short_id = ANY(${known}::text[])
        ORDER BY id FOR SHARE`;
      const today = new Map(notebooks.flatMap(({ id, short_id }) => [[id, short_id] as const, [short_id, short_id] as const]));
      return ids.map((before) => ({ before, id: today.get(asInTable(before)) ?? null }));
    },
  });
