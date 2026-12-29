import type { AuthContext } from "@k2b/cloud/server";
import { ssr } from "../../config";
import { accountIdFromPath } from "./account-id";
import { legacyRecordHref } from "./legacy-address";

/**
 * The former page of a service account of the organization: it leads to the record at `/app/accounts/users/:id` with the same
 * order and open key. An id that is no UUID stays a 404, as before.
 */
export default ssr<AuthContext>(async (c) => {
  const id = accountIdFromPath(c.req.param("id"));
  if (!id) return c.notFound();
  return c.redirect(legacyRecordHref(id, new URL(c.req.url).searchParams), 302);
});
