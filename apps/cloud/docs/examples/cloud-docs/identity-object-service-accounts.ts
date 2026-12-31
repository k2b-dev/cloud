import {
  busyOnLockConflict,
  defineCapabilities,
  ensureManagedServiceAccount,
  type ObjectServiceAccountLevel,
  type ObjectServiceAccountsDeclaration,
  removeManagedServiceAccount,
  resourceEnded,
  resourceRestored,
  sql,
  takeOverServiceAccounts,
} from "@k2b/cloud";
import { createAccess, deleteAccess, getEffectivePermission, ok, updateAccess } from "@k2b/cloud/server";
import type { TransactionSQL } from "bun";

const accountEntry = async (tx: TransactionSQL, itemId: string, serviceAccountId: string) => {
  const [entry] = await tx<{ id: string }[]>`
    SELECT a.id FROM inventory.item_access i JOIN auth.access a ON a.id = i.access_id
    WHERE i.item_id = ${itemId}::uuid AND a.service_account_id = ${serviceAccountId}::uuid`;
  return entry ?? null;
};

const itemServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write"],
  authorize: async (tx, { id }, { authority }) => {
    // The id can be any text, so compare it as text.
    const [item] = await tx<{ id: string }[]>`
      SELECT id FROM inventory.items WHERE id::text = ${id} AND deleted_at IS NULL FOR UPDATE`;
    if (!item) return ok(null);
    const entries = await tx<{ access_id: string }[]>`SELECT access_id FROM inventory.item_access WHERE item_id = ${item.id}::uuid`;
    const accessIds = entries.map((entry) => entry.access_id);
    return ok({ id: item.id, level: await getEffectivePermission({ accessIds, subject: authority.accessSubject }, tx) });
  },
  grants: {
    read: (tx, { id }, serviceAccountIds) =>
      tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
        SELECT a.service_account_id AS "serviceAccountId", a.permission AS level
        FROM inventory.item_access i JOIN auth.access a ON a.id = i.access_id
        WHERE i.item_id = ${id}::uuid AND a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const entry = await accountEntry(tx, id, serviceAccountId);
      if (entry) return updateAccess({ id: entry.id, permission: level, object: ref }, tx);
      const created = await createAccess({ principal: { type: "service_account", serviceAccountId }, permission: level, object: ref }, tx);
      if (created.ok) await tx`INSERT INTO inventory.item_access (item_id, access_id) VALUES (${id}::uuid, ${created.data.id}::uuid)`;
      return created;
    },
    remove: async (tx, { id }, serviceAccountId) => {
      const entry = await accountEntry(tx, id, serviceAccountId);
      return entry ? deleteAccess({ id: entry.id }, tx) : ok();
    },
  },
};

export const inventoryAccountCapabilities = defineCapabilities({
  protocolVersion: 2,
  types: {
    item: {
      title: "Inventory item",
      description: "One item in the inventory catalog.",
      serviceAccounts: itemServiceAccounts,
    },
  },
});

const itemRef = (id: string) => ({ type: "inventory.item", id });

export const deleteItem = (id: string) =>
  busyOnLockConflict(() =>
    sql.begin(async (tx) => {
      const [item] = await tx<{ id: string }[]>`
        UPDATE inventory.items SET deleted_at = now() WHERE id = ${id}::uuid RETURNING id`;
      if (item) await resourceEnded(tx, itemRef(item.id));
    }),
  );

export const restoreItem = (id: string) =>
  busyOnLockConflict(() =>
    sql.begin(async (tx) => {
      const [item] = await tx<{ id: string }[]>`
        UPDATE inventory.items SET deleted_at = NULL WHERE id = ${id}::uuid RETURNING id`;
      if (item) await resourceRestored(tx, itemRef(item.id));
    }),
  );

const reminder = (itemId: string, reminderId: string) => ({
  owner: itemRef(itemId),
  for: { type: "inventory.reminder", id: reminderId },
});

export const startReminder = (itemId: string, reminderId: string) =>
  ensureManagedServiceAccount({ ...reminder(itemId, reminderId), name: "Inventory reminder" });

export const stopReminder = (itemId: string, reminderId: string) => removeManagedServiceAccount(reminder(itemId, reminderId));

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** A UUID in capital letters is the same ID. In any other ID they can make another one. */
const sameUuid = (id: string) => (UUID.test(id) ? id.toLowerCase() : id);

export const takeOverItemAccounts = () =>
  takeOverServiceAccounts(inventoryAccountCapabilities, "item", {
    // The `resourceType` that your application used for these accounts until now.
    type: "inventory_item",
    objects: async (tx, ids) => {
      const known = ids.map(sameUuid);
      const items = await tx<{ id: string; old_id: string }[]>`
        SELECT id, old_id FROM inventory.items
        WHERE (old_id IN ${tx(ids)} OR lower(old_id) IN ${tx(known)} OR id::text IN ${tx(known)})
          AND deleted_at IS NULL ORDER BY id FOR SHARE`;
      // A key can have been created with the ID of today, so both IDs lead to the item. An ID can be any text.
      const today = new Map(items.flatMap(({ id, old_id }) => [[id, id] as const, [sameUuid(old_id), id] as const]));
      return ids.map((before) => ({ before, id: today.get(sameUuid(before)) ?? null }));
    },
    // Every scope that your application accepted besides `read`, `write` and `admin`.
    scopes: { "inventory:import": "write" },
  });
