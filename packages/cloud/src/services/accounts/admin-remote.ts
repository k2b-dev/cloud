import type { SQL } from "bun";
import type { MutationResult } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { ACCOUNT_SOURCE_OWNED, coreMayWriteAccount } from "../account-source/fence";
import type { AuditActor } from "../audit";
import { logger } from "../logging";
import { AdminGuardError, adminMutation, listUsableAdmins, losesAdminInvariant } from "./admin-guard";

/** Check under the admin lock, release it for the directory call, then commit its actual effect.
 * A grant during the call cannot undo a directory deletion; it follows the forced-loss rule.
 */
export const remoteAdminMutation = async <T>(
  change: {
    id: string;
    source: "core" | "freeipa";
    operation: string;
    rejectAdmin: boolean;
    removesUsable: boolean;
    nextExpiry?: Date | null;
    actor?: AuditActor;
  },
  remote: () => Promise<MutationResult<T>>,
  commit: (tx: SQL, data: T, observedAt: string) => Promise<MutationResult<T>>,
  db: SQL = sql,
): Promise<MutationResult<T>> => {
  const context = { action: `accounts.user.${change.operation}`, actor: change.actor, target: { type: "user", id: change.id } };
  const prepared = await adminMutation(
    context,
    async (tx): Promise<MutationResult<{ observedAt: string; previousExpiry: Date | null; reservedExpiry: boolean }>> => {
      // Before the directory call: an account an application manages is refused here, not after the remote change.
      if (!(await coreMayWriteAccount(tx, change.id))) return ACCOUNT_SOURCE_OWNED;
      const [user] = await tx<{ source: string; is_admin: boolean; profile: string; account_expires: Date | null }[]>`
      SELECT source,is_admin,profile,account_expires FROM auth.users WHERE id=${change.id}::uuid FOR UPDATE`;
      if (!user || user.source !== change.source)
        return { ok: false, code: "ACCOUNT_CHANGED", status: 409, error: "The account changed. Refresh and retry." };
      if (change.rejectAdmin && user.is_admin && user.profile === "user")
        return {
          ok: false,
          code: "ADMIN_REMOVE_FIRST",
          status: 409,
          error: "Remove administrator authority through its owner before changing this account's source or deleting it.",
        };
      const before = await listUsableAdmins(tx);
      if (
        change.removesUsable &&
        losesAdminInvariant(
          before,
          before.flatMap((row) =>
            row.id !== change.id
              ? [row]
              : change.nextExpiry === undefined || (change.nextExpiry && change.nextExpiry <= new Date())
                ? []
                : [{ ...row, account_expires: change.nextExpiry }],
          ),
        )
      )
        throw new AdminGuardError();
      // Take the observation before the RPC, so a newer directory read can supersede it.
      const [clock] = await tx<
        { at: string }[]
      >`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`;
      // Reserve only stricter expiry changes. A relaxed date cannot protect another
      // administrator's removal until the directory has confirmed the change.
      const reservedExpiry = change.nextExpiry != null && (user.account_expires === null || change.nextExpiry < user.account_expires);
      if (reservedExpiry)
        await tx`UPDATE auth.users SET account_expires=${change.nextExpiry},account_expires_observed_at=${clock!.at}::timestamptz
          WHERE id=${change.id}::uuid`;
      return { ok: true, data: { observedAt: clock!.at, previousExpiry: user.account_expires, reservedExpiry } };
    },
    db,
  );
  if (!prepared.ok) return prepared;
  const restoreExpiry = async () => {
    if (!prepared.data.reservedExpiry) return;
    await adminMutation(
      { ...context, forced: true },
      async (tx) => {
        // A newer report or expiry decision owns the row, including when this RPC fails.
        await tx`UPDATE auth.users SET account_expires=${prepared.data.previousExpiry}
        WHERE id=${change.id}::uuid AND source=${change.source}
          AND account_expires_observed_at=${prepared.data.observedAt}::timestamptz`;
        return { ok: true, data: undefined };
      },
      db,
    );
  };
  let response: MutationResult<T>;
  try {
    response = await remote();
  } catch (error) {
    await restoreExpiry();
    throw error;
  }
  if (!response.ok) {
    await restoreExpiry();
    return response;
  }
  try {
    return await adminMutation(
      { ...context, forced: true },
      async (tx) => {
        return commit(tx, response.data, prepared.data.observedAt);
      },
      db,
    );
  } catch (error) {
    if (change.source === "freeipa" && change.rejectAdmin && change.removesUsable)
      logger("auth:ipa:users").error("FreeIPA user was deleted but local DB update failed. Manual reconciliation needed.", {
        userId: change.id,
        operation: change.operation,
        error: error instanceof Error ? error.message : String(error),
      });
    throw error;
  }
};
