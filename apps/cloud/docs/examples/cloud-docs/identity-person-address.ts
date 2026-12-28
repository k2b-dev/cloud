import { sql } from "@k2b/cloud";
import type { AppMeta } from "@k2b/cloud/contracts";
import { authorizedId, createPermissionContext, grantRule } from "@k2b/cloud/server";
import { readAuthorityOfPerson } from "@k2b/cloud/services/identity";

const shelfRule = grantRule({
  name: "inventory.shelf",
  canonicalize: (id) => id.toLowerCase(),
  binding: () => false,
  accessIds: (id) => sql`SELECT access_id FROM inventory.shelf_access WHERE shelf_id = ${id}::uuid`,
});

/** The shelf that the person behind the address may read now, or `null`. */
export async function readableShelf(app: { meta: AppMeta }, address: { userId: string; shelfId: string }) {
  const authority = await readAuthorityOfPerson(address.userId, app.meta);
  if (!authority) return null;
  const access = await createPermissionContext(authority).require(shelfRule, address.shelfId, "read");
  if (!access.ok) return null;
  return authorizedId(access.data, shelfRule, "read");
}
