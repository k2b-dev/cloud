import { requirePermission } from "@k2b/cloud/server";
import { CodeDataError } from "./access";
import type { CodeResourceContext } from "./permissions";

/** Source reads require the resource's editor right, while retaining a read credential ceiling.
 * Cloud administration alone grants only the separate approval source reader.
 */
export function requireCodeSourcePermission(context: CodeResourceContext): void {
  if (!requirePermission(context.permissions, "source", "read").ok) throw new CodeDataError("NOT_FOUND", "Code not found.");
}
