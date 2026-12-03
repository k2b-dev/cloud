import type { SQL } from "bun";
import type { MutationResult } from "../../contracts/shared";
import type { AuditActor } from "../audit";
import { audit } from "../audit";
import { session } from "../session";
import { adminMutation } from "./admin-guard";

export const adminRolloutError = async (tx: SQL): Promise<MutationResult<never> | null> => {
  const [waiting] = await tx`SELECT 1 FROM settings.migrations WHERE name='account-admin-fields-v1'
    AND applied_at + interval '6 minutes' > clock_timestamp()`;
  return waiting
    ? { ok: false, status: 409, code: "ADMIN_UPGRADE_PENDING", error: "Administrator changes are available six minutes after the upgrade." }
    : null;
};

/** Core is the single writer when the source has not been given authority. */
export const setAccountAdmin = async (params: { id: string; admin: boolean; actor?: AuditActor }): Promise<MutationResult<void>> =>
  adminMutation({ action: "accounts.user.set_admin", actor: params.actor, target: { type: "user", id: params.id } }, async (tx) => {
    const [row] = await tx<{ source: string; profile: string; is_admin: boolean; may_set_admin: boolean }[]>`
      SELECT u.source,u.profile,u.is_admin,coalesce(s.may_set_admin,false) AS may_set_admin
      FROM auth.users u LEFT JOIN auth.sources s ON s.id=u.source WHERE u.id=${params.id}::uuid FOR UPDATE OF u`;
    if (!row) return { ok: false, error: "User not found", status: 404 };
    if (row.source !== "core") {
      const waiting = await adminRolloutError(tx);
      if (waiting) return waiting;
      if (row.may_set_admin)
        return {
          ok: false,
          error: `Administrator authority is managed by source '${row.source}'.`,
          code: "ADMIN_SOURCE_MANAGED",
          status: 409,
        };
    }
    if (params.admin && row.profile !== "user") return { ok: false, error: "Guest accounts cannot be granted admin access", status: 400 };
    if (row.is_admin === params.admin)
      return { ok: false, error: params.admin ? "Account is already an admin" : "Account is not an admin", status: 409 };
    await tx`UPDATE auth.users SET is_admin=${params.admin} WHERE id=${params.id}::uuid`;
    await audit.record(
      {
        action: "accounts.user.set_admin",
        outcome: "allowed",
        actor: params.actor,
        target: { type: "user", id: params.id },
        metadata: { admin: params.admin, owner: "core", source: row.source },
      },
      tx,
    );
    return { ok: true, data: undefined };
  });

export const setAccountLocked = async (params: { id: string; locked: boolean; actor?: AuditActor }): Promise<MutationResult<void>> =>
  adminMutation({ action: "accounts.user.set_locked", actor: params.actor, target: { type: "user", id: params.id } }, async (tx) => {
    const [row] = await tx`SELECT source FROM auth.users WHERE id=${params.id}::uuid FOR UPDATE`;
    if (!row) return { ok: false, error: "User not found", status: 404 };
    if (row.source !== "core")
      return { ok: false, error: "Manage this account's lock through its source.", status: 409, code: "SOURCE_MANAGED" };
    await tx`UPDATE auth.users SET status=${params.locked ? "locked" : "active"},status_observed_at=clock_timestamp() WHERE id=${params.id}::uuid`;
    if (params.locked) await session.revokeAllForUserInTransaction(tx, params.id);
    await audit.record(
      {
        action: "accounts.user.set_locked",
        outcome: "allowed",
        actor: params.actor,
        target: { type: "user", id: params.id },
        metadata: { locked: params.locked },
      },
      tx,
    );
    return { ok: true, data: undefined };
  });
