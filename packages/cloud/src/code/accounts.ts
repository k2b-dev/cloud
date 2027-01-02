import type { TransactionSQL } from "bun";
import { type CloudResourceRef, CloudResourceRefSchema, cloudResourceRefAppId } from "../contracts/capabilities";
import { appEventBinding } from "../events/app-events";
import { connections } from "../runtime/connections";

/** Write the owner's title in the transaction that renames it. No Code means a harmless no-op.
 * Only this application's declared Code owners are accepted; UUID grants are unchanged.
 */
export async function codeOwnerTitleChanged(tx: TransactionSQL, ref: CloudResourceRef, title: string): Promise<void> {
  const owner = CloudResourceRefSchema.parse(ref);
  const appId = connections().appId;
  const binding = appEventBinding(appId);
  if (cloudResourceRefAppId(owner) !== appId || !binding.compiled.manifest.code?.owners.includes(owner.type.slice(appId.length + 1)))
    throw new Error("Code owner must belong to this application's declared code.owners");
  // The Code holds the reference to its account. The technical name of an account finds nothing.
  await tx`UPDATE auth.service_accounts account SET title=${title} FROM code.codes code
    WHERE code.owner_kind='resource' AND code.owner_type=${owner.type} AND code.owner_id=${owner.id} AND account.id=code.service_account_id
      AND account.managed_by_app='core' AND account.managed_for_type='core.code' AND account.managed_for_id=code.id
      AND account.title IS DISTINCT FROM ${title}`;
}
