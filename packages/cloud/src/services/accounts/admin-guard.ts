import { SQL, type SQLQuery } from "bun";
import type { MutationResult } from "../../contracts/shared";
import { wakeIdentityAccessChanged } from "../../events/app-access";
import { sql } from "../../runtime/clients";
import { readAppApprovalConfig } from "../app-approval-config";
import { type AuditActor, type AuditTarget, audit } from "../audit";
import { getFreeIpaConfig } from "../freeipa-config";
import { readStates } from "../settings/store";
import { resolveWebAuthnRp } from "../webauthn-rp";
import { adminSql, reservedEmergencyIdentitySql } from "./identity";

export type AdminChange = {
  action: string;
  actor?: AuditActor;
  target?: AuditTarget;
  forced?: boolean;
  /** Bounds every lock wait of the transaction, the administrator lock's included. */
  lockWaitMs?: number;
};
export const touchesAdminSignIn = (keys: string[]): boolean =>
  keys.some((key) =>
    [
      "user.category.login.enabled",
      "user.category.freeipa.enabled",
      "app.url",
      "user.app_approval.enabled",
      "user.app_approval.origin",
      "freeipa.admin_groups",
      "freeipa.enable",
      "freeipa.url",
      "freeipa.service_user",
      "freeipa.service_password",
      "freeipa.ca_cert",
      "freeipa.groups.base_sync",
      "freeipa.groups.base_ipa_realm",
    ].includes(key),
  );
export class AdminGuardError extends Error {
  readonly code = "LAST_ADMIN";
  readonly status = 409;
  constructor() {
    super("Keep an active administrator without an expiry date and with a configured sign-in method.");
  }
}

export class AdminScopeChangeError extends Error {
  readonly code = "ADMIN_REMOVE_FIRST";
  readonly status = 409;
  constructor(readonly affectedAccounts: { id: string; uid: string; displayName: string | null }[]) {
    super(
      `Remove administrator authority through its owner before changing directory scope for: ${affectedAccounts
        .map((account) => (account.displayName ? `${account.displayName} (${account.uid})` : account.uid))
        .join(", ")}.`,
    );
  }
}

/** Always first, before any table or row lock. Repeatable-read snapshots cannot enforce this invariant. */
export const lockAdmins = async (tx: SQL): Promise<void> => {
  const [isolation] = await tx`SELECT current_setting('transaction_isolation') AS level`;
  if (isolation?.level !== "read committed") throw new Error("Administrator changes require READ COMMITTED");
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.admins', 0))`;
};

/** Readers hold a shared lock across their multi-statement snapshot. */
export const lockAdminsShared = async (tx: SQL): Promise<void> => {
  await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('core.auth.admins',0))`;
};

/** Configuration, never network reachability, determines whether a credential is usable. */
export const readUsableAdminPolicy = async (db: SQL) => {
  const categories = await readStates(["user.category.login.enabled", "user.category.freeipa.enabled", "app.url"], db);
  const enabled = (key: string) => {
    const state = categories.get(key);
    return state?.stored !== "unreadable" && state?.value === true;
  };
  let directoryPassword = false;
  try {
    const config = await getFreeIpaConfig(db);
    directoryPassword = config.enabled && config.configured;
  } catch (error) {
    // A database error, such as a cancelled statement, is no configuration answer.
    if (error instanceof SQL.PostgresError) throw error;
    /* An unreadable connection cannot count as a sign-in method. */
  }
  let issuer = "";
  let app = false;
  let passkeyRp = "";
  const url = categories.get("app.url");
  if (url?.stored !== "unreadable" && typeof url?.value === "string") {
    try {
      passkeyRp = resolveWebAuthnRp({ appUrl: url.value, appName: "" }).rpID;
    } catch {
      /* Invalid configuration supplies no RP. */
    }
  }
  try {
    const config = await readAppApprovalConfig(db);
    issuer = config.issuer;
    app = config.enabled && !!config.appOrigin;
  } catch (error) {
    if (error instanceof SQL.PostgresError) throw error;
    /* Missing or invalid origin makes device sign-in unavailable. */
  }
  return {
    core: enabled("user.category.login.enabled"),
    freeipa: enabled("user.category.freeipa.enabled"),
    directoryPassword,
    app,
    issuer,
    passkeyRp,
  };
};

export const usableAdminSql = (alias: string, policy: Awaited<ReturnType<typeof readUsableAdminPolicy>>): SQLQuery => {
  const { directoryPassword, app, issuer } = policy;
  const id = sql(`${alias}.id`);
  return sql`(${adminSql(alias)} AND ${sql(`${alias}.status`)}='active'
    AND (${sql(`${alias}.account_expires`)} IS NULL OR ${sql(`${alias}.account_expires`)}>${new Date()})
    AND NOT ${reservedEmergencyIdentitySql(alias)}
    AND ((${sql(`${alias}.source`)}='core' AND ${policy.core})
      OR (${sql(`${alias}.source`)}='freeipa' AND ${policy.freeipa}))
    AND (EXISTS (SELECT 1 FROM auth.webauthn_credentials c WHERE c.user_id=${id} AND c.rp_id=${policy.passkeyRp} AND ${!!policy.passkeyRp})
      OR ${app ? sql`EXISTS (SELECT 1 FROM auth.app_devices d WHERE d.user_id=${id} AND d.issuer=${issuer} AND d.revoked_at IS NULL)` : sql`false`}
      OR (${sql(`${alias}.source`)}='core' AND NULLIF(trim(${sql(`${alias}.mail`)}),'') IS NOT NULL
        AND NOT ${reservedEmergencyIdentitySql(alias)}
        AND NOT EXISTS (SELECT 1 FROM auth.users directory WHERE directory.source='freeipa'
          AND lower(trim(directory.mail))=lower(trim(${sql(`${alias}.mail`)}))))
      OR (${sql(`${alias}.source`)}='freeipa' AND ${directoryPassword})))`;
};

export type UsableAdmin = { id: string; source: string; account_expires: Date | null };
export const listUsableAdmins = async (db: SQL): Promise<UsableAdmin[]> =>
  db<
    UsableAdmin[]
  >`SELECT u.id,u.source,u.account_expires FROM auth.users u WHERE ${usableAdminSql("u", await readUsableAdminPolicy(db))} ORDER BY u.id`;

export const losesAdminInvariant = (before: UsableAdmin[], after: UsableAdmin[]): boolean =>
  (before.length > 0 && after.length === 0) ||
  (before.some((row) => row.account_expires === null) && !after.some((row) => row.account_expires === null));

/** The caller owns the transaction and lets a refusal roll it back. Success audits share that commit. */
export const guardAdmins = async <T>(tx: SQL, change: AdminChange, write: () => Promise<T>): Promise<T> => {
  await lockAdmins(tx);
  const before = await listUsableAdmins(tx);
  const targetState = async () =>
    change.target?.type === "user"
      ? tx`SELECT source,profile,is_admin,status,account_expires,mail
    FROM auth.users WHERE id=${change.target.id}::uuid AND is_admin AND profile='user'`
      : [];
  const [forcedTarget] = change.forced ? await targetState() : [];
  const result = await write();
  const after = await listUsableAdmins(tx);
  const changedTarget = forcedTarget && JSON.stringify(forcedTarget) !== JSON.stringify((await targetState())[0]);
  if (losesAdminInvariant(before, after) || (change.forced && changedTarget && after.length === 0)) {
    if (!change.forced) throw new AdminGuardError();
    await audit.record(
      {
        action: "accounts.admin.none_left",
        outcome: "allowed",
        actor: change.actor,
        target: change.target,
        metadata: { usable: after.length, unexpired: after.filter((row) => row.account_expires === null).length },
      },
      tx,
    );
  }
  return result;
};

class RetryAdminTransaction extends Error {}

/** Ordinary accounts serialize only on the affected rows. A grant must wait for
 * that row too. Release those locks before retrying an administrator change in
 * the global lock order; never upgrade from a row lock to the advisory lock.
 * Directory email changes also lock every Core account whose link they affect.
 */
export const withAccountAdminTransaction = async <T>(
  userId: string,
  change: AdminChange,
  write: (tx: SQL) => Promise<T>,
  db: SQL = sql,
  directoryMail?: string | null,
): Promise<T> => {
  try {
    const result = await db.begin(async (tx) => {
      // Preserve FK key-share reads while device mutations hold their device rows.
      // Non-key updates still serialize grants and the role check on these accounts.
      const users = await tx<{ is_admin: boolean; profile: string }[]>`SELECT u.is_admin,u.profile FROM auth.users u
        WHERE u.id=${userId}::uuid ${
          directoryMail === undefined
            ? sql``
            : sql`OR (u.source='core' AND NULLIF(trim(u.mail),'') IS NOT NULL
          AND (lower(trim(u.mail))=lower(trim(${directoryMail})) OR EXISTS
            (SELECT 1 FROM auth.users target WHERE target.id=${userId}::uuid AND target.source='freeipa'
              AND lower(trim(target.mail))=lower(trim(u.mail)))))`
        }
        ORDER BY u.id FOR NO KEY UPDATE`;
      if (users.some((user) => user.is_admin && user.profile === "user")) throw new RetryAdminTransaction();
      return write(tx);
    });
    wakeIdentityAccessChanged();
    return result;
  } catch (error) {
    if (error instanceof RetryAdminTransaction) return withAdminTransaction(change, write, db);
    throw error;
  }
};

/** A denied attempt is written only after rollback, so the rollback cannot erase it.
 * Both account transactions wake Core's identity delivery once they commit. */
export const withAdminTransaction = async <T>(change: AdminChange, write: (tx: SQL) => Promise<T>, db: SQL = sql): Promise<T> => {
  try {
    const result = await db.begin(async (tx) => {
      if (change.lockWaitMs !== undefined) await tx`SELECT set_config('lock_timeout', ${`${change.lockWaitMs}ms`}, true)`;
      return guardAdmins(tx, change, () => write(tx));
    });
    wakeIdentityAccessChanged();
    return result;
  } catch (error) {
    if (error instanceof AdminGuardError || error instanceof AdminScopeChangeError)
      await audit.record(
        {
          action: change.action,
          outcome: "denied",
          actor: change.actor,
          target: change.target,
          error: { code: error.code, message: error.message },
          ...(error instanceof AdminScopeChangeError ? { metadata: { affectedAccounts: error.affectedAccounts } } : {}),
        },
        db,
      );
    throw error;
  }
};

export const adminMutation = async <T>(
  change: AdminChange,
  write: (tx: SQL) => Promise<MutationResult<T>>,
  db: SQL = sql,
): Promise<MutationResult<T>> => {
  try {
    return await withAdminTransaction(change, write, db);
  } catch (error) {
    if (error instanceof AdminGuardError || error instanceof AdminScopeChangeError)
      return { ok: false, error: error.message, status: error.status, code: error.code };
    throw error;
  }
};
