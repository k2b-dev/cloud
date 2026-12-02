import type { SQL } from "bun";
import type { MutationResult } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { audit, type AuditActor } from "../audit";
import { AdminGuardError, adminMutation, listUsableAdmins, losesAdminInvariant } from "./admin-guard";

/** Check under the admin lock, release it for the directory call, then commit its actual effect.
 * A grant during the call cannot undo a directory deletion; it follows the forced-loss rule.
 */
export const remoteAdminMutation = async <T>(
  change: { id: string; source: "core" | "freeipa"; operation: string; rejectAdmin: boolean; removesUsable: boolean; actor?: AuditActor },
  remote: () => Promise<MutationResult<T>>,
  commit: (tx: SQL, data: T, observedAt: string) => Promise<MutationResult<T>>,
  db: SQL = sql,
): Promise<MutationResult<T>> => {
  const context = { action: `accounts.user.${change.operation}`, actor: change.actor, target: { type: "user", id: change.id } };
  let hadUsableAdmin = false;
  const prepared = await adminMutation(
    context,
    async (tx): Promise<MutationResult<{ observedAt: string }>> => {
      const [user] = await tx<{ source: string; is_admin: boolean }[]>`
      SELECT source,is_admin FROM auth.users WHERE id=${change.id}::uuid FOR UPDATE`;
      if (!user || user.source !== change.source)
        return { ok: false, code: "ACCOUNT_CHANGED", status: 409, error: "The account changed. Refresh and retry." };
      if (change.rejectAdmin && user.is_admin)
        return {
          ok: false,
          code: "ADMIN_REMOVE_FIRST",
          status: 409,
          error: "Remove administrator authority through its owner before changing this account's source or deleting it.",
        };
      const before = await listUsableAdmins(tx);
      hadUsableAdmin = before.length > 0;
      if (
        change.removesUsable &&
        losesAdminInvariant(
          before,
          before.filter((row) => row.id !== change.id),
        )
      )
        throw new AdminGuardError();
      // Take the observation before the RPC, so a newer directory read can supersede it.
      const [clock] = await tx<
        { at: string }[]
      >`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`;
      return { ok: true, data: { observedAt: clock!.at } };
    },
    db,
  );
  if (!prepared.ok) return prepared;
  const response = await remote();
  if (!response.ok) return response;
  return adminMutation(
    { ...context, forced: true, warnIfNone: hadUsableAdmin },
    async (tx) => {
      const result = await commit(tx, response.data, prepared.data.observedAt);
      if (result.ok) await audit.record({ ...context, outcome: "allowed" }, tx);
      return result;
    },
    db,
  );
};
