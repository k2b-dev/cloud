import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { fail, ok, type Result } from "@k2b/stdlib";
import { SQL, type TransactionSQL } from "bun";
import type { z } from "zod";
import { getProcessApplicationId, getProcessPlatformPermissions } from "../../_internal/process-identity";
import { accountCategory } from "../../contracts/account-categories";
import {
  ACCOUNT_SOURCE_LIMITS,
  type AccountSourceError,
  type AccountSourceTakeoverError,
  ReleaseHandleInputSchema,
  ReserveHandleInputSchema,
  type SourceAccountBinding,
  SourceAccountRefSchema,
  SourceAdminGuardInputSchema,
  type SourceAdminGuardResult,
  type SourceChangeInput,
  SourceChangeInputSchema,
  type SourceConflict,
  SourceCoreAccountRefSchema,
  SourceEmailQuerySchema,
  type SourceGroupAccess,
  SourceGroupRefSchema,
  SourceGroupRemoveInputSchema,
  SourceGroupUpsertInputSchema,
  SourceMembershipsInputSchema,
  type SourcePreview,
  SourcePreviewInputSchema,
  type SourceRemovedAccount,
  SourceRemovedQuerySchema,
  type SourceRemoveInput,
  SourceRemoveInputSchema,
  SourceRequestTicketInputSchema,
  SourceSettleInputSchema,
  type SourceStatus,
  SourceSyncInputSchema,
  type SourceSyncResult,
  type SourceTakeoverInput,
  SourceTakeoverInputSchema,
  type SourceTakeoverReservation,
  type SourceTakeoverResult,
  type SourceTakeoverSize,
  type SourceTakeoverStarter,
  SourceTicketRefSchema,
  SourceUpsertInputSchema,
} from "../../contracts/account-source";
import { wakeIdentityAccessChanged } from "../../events/app-access";
import { type BoundedTransactionErrors, withBoundedTransaction } from "../../runtime/bounded-transaction";
import { sql } from "../../runtime/clients";
import { decodeAccountCategoryEnabled } from "../account-category-policy";
import { writeDeletedAccountAudit } from "../account-lifecycle/audit";
import { listUsableAdmins, lockAdmins, lockAdminsShared, losesAdminInvariant, type UsableAdmin } from "../accounts/admin-guard";
import { normalizeAccountEmail } from "../accounts/email-write";
import { adminSql, emergencyIdentitySql, ordinaryAccountIdentity } from "../accounts/identity";
import { applySourceAdmins, type SourceAdminReport } from "../accounts/source-admins";
import { resolveDefaultLocalAccountExpiry } from "../accounts/switching";
import { audit } from "../audit";
import { getFreeIpaConfig } from "../freeipa-config";
import { lateMarkerSql } from "../ipa/account-observation";
import type { IpaDestructionGuardLimits } from "../ipa/sync-planning";
import { logger } from "../logging";
import { session } from "../session";
import { LASTING_ACCESS_SIGN_IN_SECONDS, requireRecentWebSession } from "../session/recent";
import { applyMembershipDiff, applySourceSnapshot, lockSourceGroups, SourceWriteRefused, uniqueConflict } from "./apply";
import { SOURCE_CALL_BUDGET_MS } from "./budget";
import { previewSnapshot } from "./preview";
import { takeoverSize } from "./takeover-budget";

const log = logger("accounts:source");

/** The process's application is the source; it must declare the permission. */
const sourceId = (): string => {
  const appId = getProcessApplicationId();
  if (!appId) throw new SourceWriteRefused("account_source_unavailable", "Start the application before writing accounts.", 500);
  if (!getProcessPlatformPermissions().includes("accounts:source"))
    throw new SourceWriteRefused("account_source_not_declared", 'Declare platformPermissions: ["accounts:source"].', 403);
  return appId;
};

/** Until the operator's switch release sets `app_owned`, Core's own directory sync is the only writer. */
const ownSource = async (tx: SQL, source: string): Promise<void> => {
  // The fence's shared source lock; snapshots serialize on their sync_generation update.
  const [row] = await tx<{ owned: boolean }[]>`SELECT auth.account_source_owned(${source}) AS owned`;
  if (!row?.owned)
    throw new SourceWriteRefused("account_source_not_owner", "This application does not own an account source in Core.", 403);
  await writeAs(tx, source);
};

/**
 * Names this transaction as the source's writer; Core's ownership fence refuses every other writer of an owned source.
 * A cooperative marker inside the operator's trusted database boundary, not an authenticated identity.
 */
const writeAs = (tx: SQL, source: string) => tx`SELECT set_config('cloud.account_source', ${source}, true)`;

/**
 * Handle writes, reservations and known-name changes take this lock; Core's handle trigger takes it too.
 * Lock order: Core's administrator lock, then accounts and groups, including rows a foreign key check locks, then this
 * lock. The handle trigger fires after its row is locked, so it keeps the same order. Writers take the source lock
 * (`ownSource`, the fence) shared and may take it late, after rows they hold. Only two transactions take it
 * exclusively, both before any row: the ownership switch, which holds no other lock, and a takeover
 * (`takeOverSource`), which holds Core's administrator lock first. A writer that holds the source lock shared and then
 * waits for Core's administrator lock, such as a sign-in that changes its account, deadlocks with a takeover;
 * PostgreSQL ends one of them (40P01), which a source call answers as `account_source_unavailable`.
 */
const lockHandles = (tx: SQL) => tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.handles', 0))`;

/** Core's destruction limits per source, in the caller's transaction; the FreeIPA source keeps its existing settings. */
const destructionLimitsIn = async (tx: SQL, source: string) => {
  if (source !== "freeipa") throw new Error(`No destruction limits for account source ${source}`);
  return (await getFreeIpaConfig(tx)).syncGuard;
};

const destructionLimits = (source: string) => begin((tx) => destructionLimitsIn(tx, source));

const parse = <T extends z.ZodType>(schema: T, input: unknown): z.infer<T> => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new SourceWriteRefused("invalid_input", parsed.error.issues[0]?.message ?? "Invalid input", 400);
  return parsed.data;
};

const unique = (values: string[], what: string) => {
  if (new Set(values).size !== values.length) throw new SourceWriteRefused("invalid_input", `Duplicate ${what}`, 400);
};

export { SOURCE_CALL_BUDGET_MS };

/** When the running call's budget ends (`performance.now()`); null for a full snapshot. */
const callDeadline = new AsyncLocalStorage<number | null>();

class CallBudgetEnded extends Error {}

const budgetErrors: BoundedTransactionErrors = {
  unavailable: () => new CallBudgetEnded(),
  expired: () => new CallBudgetEnded(),
  forbidden: () => new Error("An account source transaction used a database method a bounded transaction does not offer"),
};

/**
 * Every transaction of a call ends when the call's budget does, from waiting for a connection through COMMIT: each
 * statement gets the budget left, and one still running at the end is cancelled (see `withBoundedTransaction`). Once
 * the budget ended, every later statement and the COMMIT of the transaction fail too, also when the work caught the
 * first failure.
 */
const begin = async <T>(work: (tx: TransactionSQL) => Promise<T>): Promise<T> => {
  const deadline = callDeadline.getStore() ?? null;
  if (deadline === null)
    return sql.begin(async (tx) => {
      await tx`SELECT set_config('lock_timeout', ${`${SOURCE_CALL_BUDGET_MS}ms`}, true)`;
      return work(tx);
    });
  const remaining = Math.floor(deadline - performance.now());
  if (remaining < 1) throw new CallBudgetEnded();
  try {
    return await withBoundedTransaction(sql, { budgetMs: remaining, errors: budgetErrors, savepointPrefix: "account_source" }, (tx) =>
      work(tx),
    );
  } catch (error) {
    // Waiting for a connection ends with the transaction's budget (the call's, rounded down) as a timeout.
    if (error instanceof DOMException && error.name === "TimeoutError") throw new CallBudgetEnded();
    throw error;
  }
};

/**
 * A call whose budget ended, or a statement PostgreSQL ended first: a lock or statement timeout, or a deadlock it
 * resolved by ending this transaction. Each is passing; the same call may succeed again.
 */
const budgetEnded = (error: unknown) =>
  error instanceof CallBudgetEnded ||
  (error instanceof Error && "errno" in error && (error.errno === "55P03" || error.errno === "57014" || error.errno === "40P01"));

/**
 * The call answers by its deadline whatever it awaits: a settings read outside a transaction, or a transaction's
 * recovery after the budget ended (cancel and rollback), which may take longer. What still runs then cannot start a
 * new transaction (`begin` refuses), and a running one ends with its own budget; only a COMMIT already under way can
 * still land, as with any answer that is lost on the way.
 */
const withinDeadline = <T>(call: Promise<T>, deadline: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let answered = false;
  const ended = new Promise<never>((_resolve, reject) => {
    // runtime-timer: lives only while one call runs; the call's end clears it
    timer = setTimeout(() => reject(new CallBudgetEnded()), Math.max(0, deadline - performance.now()));
  });
  call.catch((error: unknown) => {
    if (answered && !budgetEnded(error))
      log.warn("An account source call failed after it answered", { error: error instanceof Error ? error.message : String(error) });
  });
  return Promise.race([call, ended]).finally(() => {
    answered = true;
    clearTimeout(timer);
  });
};

const run = async <T>(
  work: () => Promise<T>,
  deadline: number | null = performance.now() + SOURCE_CALL_BUDGET_MS,
): Promise<Result<T, AccountSourceError>> => {
  try {
    const call = callDeadline.run(deadline, work);
    return ok(await (deadline === null ? call : withinDeadline(call, deadline)));
  } catch (error) {
    if (error instanceof SourceWriteRefused) return fail({ code: error.code, message: error.message, status: error.status });
    if (budgetEnded(error))
      return fail({
        code: "account_source_unavailable",
        message: "Core is busy with another write of this source; try again.",
        status: 503,
      });
    if (error instanceof HandleTaken)
      return fail({
        code: "handle_taken",
        message: "The handle is taken.",
        status: 409,
        ...(error.suggestion ? { suggestion: error.suggestion } : {}),
      });
    log.error("Account source write failed", failure(error));
    return fail({ code: "account_source_unavailable", message: "Core could not store the account source write.", status: 500 });
  }
};

/** A PostgreSQL error by its code only: its message may quote a value of the call, such as an invalid ID. */
const failure = (error: unknown) =>
  error instanceof SQL.PostgresError
    ? { errno: error.errno, ...(error.constraint ? { constraint: error.constraint } : {}) }
    : { error: error instanceof Error ? error.message : String(error) };

class HandleTaken extends Error {
  constructor(readonly suggestion: string | undefined) {
    super("The handle is taken");
  }
}

/** Taken: by an account or group of that kind, a reservation of someone else, or a name another source knows. */
const handleTaken = async (tx: SQL, params: { kind: "account" | "group"; handle: string; source: string; account?: string }) => {
  const account = params.account ?? null;
  const [row] = await tx<{ taken: boolean }[]>`SELECT (
      CASE WHEN ${params.kind} = 'account'
        THEN EXISTS (SELECT 1 FROM auth.users WHERE uid = ${params.handle} AND id IS DISTINCT FROM ${account}::uuid)
        ELSE EXISTS (SELECT 1 FROM auth.groups WHERE name = ${params.handle}) END
      OR EXISTS (SELECT 1 FROM auth.handle_reservations WHERE kind = ${params.kind} AND handle = ${params.handle}
        AND (source <> ${params.source} OR account_id IS DISTINCT FROM ${account}::uuid))
      OR EXISTS (SELECT 1 FROM auth.source_names WHERE name = ${params.handle} AND source <> ${params.source})
    ) AS taken`;
  return row?.taken === true;
};

/** Applies administrator reports, when given, and records when no usable administrator is left. */
const adminStep = async (tx: TransactionSQL, source: string, reports: SourceAdminReport[] | null, before: UsableAdmin[]) => {
  const kept = reports ? (await applySourceAdmins(tx, source, reports)).protected : [];
  const after = await listUsableAdmins(tx);
  // Effects of the source are authoritative; losing the last administrator is recorded, not refused.
  if (losesAdminInvariant(before, after))
    await audit.record(
      {
        action: "accounts.admin.none_left",
        outcome: "allowed",
        target: { type: "account_source", id: source },
        metadata: { usable: after.length, unexpired: after.filter((row) => row.account_expires === null).length },
      },
      tx,
    );
  return kept;
};

/**
 * A full snapshot applies its reports after the account commit, as Core's own directory sync does: its write may take
 * long, and Core's administrator lock is not held for it. Administrator decisions are Core's, not source data: no
 * source lock, so Core's administrator lock comes first.
 */
const finishAdmins = (source: string, reports: SourceAdminReport[] | null, before: UsableAdmin[]): Promise<string[]> =>
  begin((tx) => adminStep(tx, source, reports, before));

/**
 * The write of one call and Core's administrator step in one transaction: a call that fails before its commit changed
 * nothing, also with a ticket, so the source may send it again. Core's administrator lock comes first, as the lock
 * order requires. As with any call, the answer can also come while the commit is under way.
 *
 * The administrator step can change other accounts of the source: those with administrator rights or a claim, a set
 * that only changes under Core's administrator lock. `work` gets them and locks them together with its own accounts,
 * in ID order, so a snapshot that locks the source's accounts never waits for this call while this call waits for it.
 */
const writeWithAdmins = <T>(
  source: string,
  work: (tx: TransactionSQL, adminAccounts: string[]) => Promise<T>,
  reportsOf: (value: T) => SourceAdminReport[] | null = () => null,
): Promise<{ value: T; protectedAdmins: string[] }> =>
  begin(async (tx) => {
    await lockAdmins(tx);
    const before = await listUsableAdmins(tx);
    const adminAccounts = (
      await tx<{ id: string }[]>`SELECT id FROM auth.users WHERE source = ${source} AND (is_admin OR admin_claim)`
    ).map((row) => row.id);
    const value = await work(tx, adminAccounts);
    return { value, protectedAdmins: await adminStep(tx, source, reportsOf(value), before) };
  });

const accountOf = async (tx: SQL, source: string, externalId: string) => {
  const [row] = await tx<{ id: string; uid: string; mail: string | null; display_name: string; profile: "user" | "guest" }[]>`
    SELECT id, uid, mail, display_name, profile FROM auth.users WHERE source = ${source} AND external_id = ${externalId}
    FOR NO KEY UPDATE`;
  if (!row) throw new SourceWriteRefused("not_found", "No account of this source has that external ID.", 404);
  return row;
};

/** An administrator's ticket is for the takeover they just confirmed. */
const ADMINISTRATOR_TICKET_SECONDS = 15 * 60;

/** Moving an account into a source is a change of sign-in: it needs a browser sign-in from the last ten minutes. */
const rejectSignIn = (code: "REAUTHENTICATE" | "FORBIDDEN"): never => {
  if (code === "REAUTHENTICATE") throw new SourceWriteRefused("reauthenticate", "Sign in again to confirm it is you.", 403);
  throw new SourceWriteRefused("ticket_invalid", "This account cannot confirm a change of its source.", 403);
};

/** A web session of the person: the session family `sid` of the account `userId`. */
export type SourceTicketSignIn = { userId: string; sid: string };

/**
 * Locks accounts in ID order until commit, so a sign-out everywhere, a lock or an administrator change of one of them
 * waits for this transaction or comes first.
 *
 * Core's lock order for accounts: the administrator lock (`lockAdmins`), then account rows in ID order, then rows that
 * reference an account (sessions, phones, devices, device authorizations, memberships, tickets), then the handle lock.
 * An account locked before such rows is locked FOR NO KEY UPDATE or FOR SHARE, never FOR UPDATE, as sign-out
 * everywhere, sessions and app approval do: a transaction that already holds a referencing row, a device during a
 * terminal sign-in decision for example, then completes its foreign key check (FOR KEY SHARE) instead of waiting.
 * Only deleting an account or changing its username takes FOR UPDATE; deleting cascades to its tickets.
 */
const lockAccounts = async (tx: SQL, accounts: Record<string, "share" | "update">) => {
  for (const id of Object.keys(accounts).sort()) {
    if (accounts[id] === "share") await tx`SELECT 1 FROM auth.users WHERE id = ${id}::uuid FOR SHARE`;
    else await tx`SELECT 1 FROM auth.users WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
  }
};

/**
 * A Linux identity Core manages itself would stop applying once a source owns the account, and its files would lose their
 * owner, so such an account keeps its source.
 */
const refuseLocalLinuxIdentity = async (tx: SQL, account: string) => {
  const [linux] = await tx`SELECT 1 FROM auth.user_posix WHERE user_id = ${account}::uuid AND managed_by = 'local'`;
  if (linux)
    throw new SourceWriteRefused("local_linux_identity", "The account has a Linux identity in Core, so it cannot change its source.", 409);
};

/** One open ticket per account and source: a newer one replaces it. Only a Core account that is no administrator moves. */
const issueTicket = async (tx: SQL, ticket: { account: string; source: string; issuedBy: string | null; request: string | null }) => {
  const [account] = await tx<{ source: string; auth_epoch: string; admin: boolean }[]>`
    SELECT source, auth_epoch::text, ${adminSql("u")} OR ${emergencyIdentitySql("u")} AS admin
    FROM auth.users u WHERE id = ${ticket.account}::uuid`;
  if (!account || account.source !== "core")
    throw new SourceWriteRefused("ticket_invalid", "Only a Core account can move into an account source.", 409);
  if (account.admin)
    throw new SourceWriteRefused("account_conflict", "Remove administrator authority before the account changes its source.", 409);
  await refuseLocalLinuxIdentity(tx, ticket.account);
  const [owned] = await tx`SELECT 1 FROM auth.sources WHERE id = ${ticket.source} AND app_owned`;
  if (!owned) throw new SourceWriteRefused("account_source_not_owner", "No application owns this account source in Core.", 403);
  const [row] = await tx<{ id: string }[]>`INSERT INTO auth.source_change_tickets
      (account_id, source, auth_epoch, issued_by, request, expires_at)
    VALUES (${ticket.account}::uuid, ${ticket.source}, ${account.auth_epoch}::bigint, ${ticket.issuedBy}::uuid, ${ticket.request},
      CASE WHEN ${ticket.issuedBy}::uuid IS NULL THEN NULL ELSE now() + ${ADMINISTRATOR_TICKET_SECONDS} * interval '1 second' END)
    ON CONFLICT (account_id, source) DO UPDATE SET id = gen_random_uuid(), auth_epoch = EXCLUDED.auth_epoch,
      issued_by = EXCLUDED.issued_by, request = EXCLUDED.request, expires_at = EXCLUDED.expires_at, created_at = now()
    RETURNING id`;
  return row!.id;
};

/**
 * Core's own side of a takeover. Core's confirmation page calls this for an administrator who allowed moving one Core
 * account into `source`; the ticket goes back to the source application, which uses it once with `changeSource`.
 */
export const accountSourceTickets = {
  issueForAdministrator: (params: {
    signIn: SourceTicketSignIn;
    account: string;
    source: string;
  }): Promise<Result<{ ticket: string }, AccountSourceError>> =>
    run(() =>
      begin(async (tx) => {
        // The administrator's authority and sign-in, and the account's epoch, hold until the ticket is stored.
        await lockAdminsShared(tx);
        await lockAccounts(tx, { [params.signIn.userId]: "share", [params.account]: "share" });
        await requireRecentWebSession(tx, params.signIn, LASTING_ACCESS_SIGN_IN_SECONDS, rejectSignIn);
        const [administrator] = await tx`SELECT 1 FROM auth.users u WHERE id = ${params.signIn.userId}::uuid AND ${adminSql("u")}`;
        if (!administrator) throw new SourceWriteRefused("ticket_invalid", "Only an administrator confirms this change.", 403);
        const ticket = await issueTicket(tx, {
          account: params.account,
          source: params.source,
          issuedBy: params.signIn.userId,
          request: null,
        });
        await audit.record(
          {
            action: "accounts.source.ticket_issued",
            outcome: "allowed",
            actor: { userId: params.signIn.userId },
            target: { type: "account", id: params.account },
            metadata: { source: params.source, kind: "administrator" },
          },
          tx,
        );
        return { ticket };
      }),
    ),
};

/** Takes over a Core account: the ticket is used once, in the transaction of the change, after every binding is checked again. */
const takeOver = async (
  tx: TransactionSQL,
  source: string,
  change: Extract<SourceChangeInput, { direction: "takeover" }>,
  adminAccounts: string[],
) => {
  // Core's administrator lock first: no administrator change commits while this change relies on one.
  await lockAdminsShared(tx);
  await ownSource(tx, source);
  const unknown = () => new SourceWriteRefused("ticket_invalid", "The ticket is unknown, used, or expired.", 403);
  // The ticket names the accounts to lock; it is used only after them, in the lock order of `lockAccounts`.
  const [named] = await tx<{ account_id: string; issued_by: string | null }[]>`
    SELECT account_id, issued_by FROM auth.source_change_tickets WHERE id = ${change.ticket}::uuid AND source = ${source}`;
  if (!named) throw unknown();
  // A takeover changes one account. The accounts of the source that the entry names are locked with it, once and before
  // the ticket, so the check below sees them as they stay; the confirming administrator is locked for the authority
  // check only.
  const entryAccounts = () => tx<{ id: string }[]>`SELECT id FROM auth.users WHERE source = ${source}
    AND (external_id = ${change.account.externalId} OR (external_id IS NULL AND uid = ${change.account.handle}))`;
  const locked: Record<string, "share" | "update"> = named.issued_by ? { [named.issued_by]: "share" } : {};
  for (const { id } of [...(await entryAccounts()), { id: named.account_id }]) locked[id] = "update";
  // The administrator step after the change may withdraw or grant their rights (`writeWithAdmins`).
  for (const id of adminAccounts) locked[id] = "update";
  await lockAccounts(tx, locked);
  const [ticket] = await tx<{ account_id: string; auth_epoch: string; issued_by: string | null; request: string | null }[]>`
    DELETE FROM auth.source_change_tickets WHERE id = ${change.ticket}::uuid AND source = ${source}
      AND account_id = ${named.account_id}::uuid AND issued_by IS NOT DISTINCT FROM ${named.issued_by}::uuid
      AND (expires_at IS NULL OR expires_at > now())
    RETURNING account_id, auth_epoch::text, issued_by, request`;
  if (!ticket) throw unknown();
  const [account] = await tx<{ id: string; uid: string; source: string; auth_epoch: string; admin: boolean }[]>`
    SELECT id, uid, source, auth_epoch::text, ${adminSql("u")} OR ${emergencyIdentitySql("u")} AS admin
    FROM auth.users u WHERE id = ${ticket.account_id}::uuid`;
  // Signing out everywhere, a lock or a new password changes the epoch and ends the ticket.
  if (!account || account.source !== "core" || account.auth_epoch !== ticket.auth_epoch)
    throw new SourceWriteRefused("ticket_invalid", "The account changed since the ticket was issued.", 403);
  if (account.admin)
    throw new SourceWriteRefused("account_conflict", "Remove administrator authority before the account changes its source.", 409);
  if (ticket.issued_by) {
    const [administrator] = await tx`SELECT 1 FROM auth.users u WHERE id = ${ticket.issued_by}::uuid AND ${adminSql("u")}`;
    if (!administrator) throw new SourceWriteRefused("ticket_invalid", "The administrator who confirmed the change no longer is one.", 403);
  }
  if (account.uid !== change.account.handle)
    throw new SourceWriteRefused("account_conflict", "The directory entry must use the account's own username.", 409);
  // Read again under the locks: an account the entry names now, also one bound after the first read, keeps the entry.
  if ((await entryAccounts()).some(({ id }) => id !== account.id))
    throw new SourceWriteRefused("account_conflict", "The directory entry belongs to another account of the source.", 409);
  // The source change clears the external ID, status and administrator fields; the snapshot then binds the entry. The
  // new email comes along, so only an address another account of the source uses conflicts.
  try {
    await tx`UPDATE auth.users SET source = ${source}, mail = ${change.account.email}, emergency_admin = false,
        source_observed_at = '-infinity'
      WHERE id = ${account.id}::uuid`;
  } catch (error) {
    const conflict = uniqueConflict(error);
    if (conflict) throw new SourceWriteRefused("account_conflict", `Core could not take over the account: ${conflict}.`, 409);
    throw error;
  }
  // Again here, for an identity given after the ticket. Read after the account's update: a provisioning that committed
  // first is seen here, a later one waits for this change and then finds the account no longer local.
  await refuseLocalLinuxIdentity(tx, account.id);
  await tx`DELETE FROM auth.handle_reservations WHERE account_id = ${account.id}::uuid`;
  const applied = await applySourceSnapshot(tx, {
    source,
    observedAt: change.observedAt,
    final: false,
    accounts: [change.account],
    groups: [],
    memberships: change.groups ? [...new Set(change.groups)].map((group) => ({ group, account: change.account.externalId })) : null,
    // Only this account: an account bound to the entry later makes the unique external ID conflict.
    onlyAccount: account.id,
  });
  const conflict = applied.result.conflicts[0];
  if (conflict) throw new SourceWriteRefused("account_conflict", `Core could not take over the account: ${conflict.code}.`, 409);
  if (applied.result.accounts.updated !== 1)
    throw new SourceWriteRefused("account_conflict", "Core could not bind the account to the directory entry.", 409);
  await session.revokeAllForUserInTransaction(tx, account.id);
  await audit.record(
    {
      action: "accounts.source.changed",
      outcome: "allowed",
      actor: ticket.issued_by ? { userId: ticket.issued_by } : { userId: account.id },
      target: { type: "account", id: account.id },
      metadata: { from: "core", to: source, ticket: ticket.issued_by ? "administrator" : "request", request: ticket.request },
    },
    tx,
  );
  return { accountId: account.id, adminReports: applied.adminReports };
};

/** Returns an account of the source to Core; the source decides when, so no ticket is needed. */
const giveBack = async (
  tx: TransactionSQL,
  source: string,
  change: Extract<SourceChangeInput, { direction: "return" }>,
  accountExpires: Date | null,
) => {
  await ownSource(tx, source);
  const account = await accountOf(tx, source, change.externalId);
  await moveToCore(tx, source, account.id, change.profile, change.reason, accountExpires);
  return account.id;
};

/** The account becomes a Core account with `profile` and Core's `accountExpires`, outside the source's groups, signed out. */
const moveToCore = async (
  tx: TransactionSQL,
  source: string,
  accountId: string,
  profile: "user" | "guest",
  reason: "administrator" | "expired" | "out_of_scope",
  accountExpires: Date | null,
) => {
  const account = { id: accountId };
  // The source change clears the external ID, status and administrator fields; Core's local expiry applies.
  try {
    await tx`UPDATE auth.users SET ${ordinaryAccountIdentity({ source: "core", profile })},
        account_expires = ${accountExpires}::timestamptz, source_observed_at = '-infinity'
      WHERE id = ${account.id}::uuid`;
  } catch (error) {
    // Emails are unique per kind of account: a Core account with the same email keeps the account in the source.
    if (uniqueConflict(error) === "email_taken") throw new SourceWriteRefused("email_taken", "A Core account uses the same email.", 409);
    throw error;
  }
  // Relations in the source's groups end; the account's Core groups stay.
  await tx`DELETE FROM auth.user_groups_v2 WHERE user_id = ${account.id}::uuid
    AND group_id IN (SELECT id FROM auth.groups WHERE source = ${source})`;
  await tx`DELETE FROM auth.group_manager_users_v2 WHERE user_id = ${account.id}::uuid
    AND group_id IN (SELECT id FROM auth.groups WHERE source = ${source})`;
  if (source === "freeipa") {
    await tx`DELETE FROM auth.ipa_user_effective_groups WHERE user_id = ${account.id}::uuid AND group_name <> 'cloud:admin'`;
    await tx`DELETE FROM auth.user_ipa_data WHERE user_id = ${account.id}::uuid`;
  }
  await session.revokeAllForUserInTransaction(tx, account.id);
  await audit.record(
    {
      action: "accounts.source.changed",
      outcome: "allowed",
      target: { type: "account", id: account.id },
      metadata: { from: source, to: "core", reason, profile },
    },
    tx,
  );
};

/**
 * Settles a removed account inside the caller's transaction: the source's rule returns it to Core or purges it, as
 * Core's own directory sync did. The source's row is locked shared before the account, in the order of a snapshot, so
 * a snapshot either commits first and refuses this settlement as stale, or waits for it. `accountExpires` is resolved
 * before the transaction, as for every return.
 */
const settleRemoved = async (
  tx: TransactionSQL,
  source: string,
  settlement: z.infer<typeof SourceSettleInputSchema>,
  accountExpires: Date | null,
) => {
  await ownSource(tx, source);
  const [state] = await tx<{ generation: string }[]>`SELECT sync_generation::text AS generation FROM auth.sources
    WHERE id = ${source} FOR SHARE`;
  if (Number(state?.generation) !== settlement.generation)
    throw new SourceWriteRefused("stale_generation", "Core applied another snapshot of this source since.", 409);
  const [account] = await tx<
    { id: string; uid: string; mail: string | null; display_name: string; profile: "user" | "guest"; status: string; settled: boolean }[]
  >`SELECT id, uid, mail, display_name, profile, status,
      -- compared in the database, at its microsecond precision
      status_observed_at <= (SELECT final_observed_at FROM auth.sources WHERE id = ${source}) AS settled
    FROM auth.users WHERE id = ${settlement.account}::uuid AND source = ${source} FOR NO KEY UPDATE`;
  if (!account) throw new SourceWriteRefused("not_found", "No account of this source has that ID.", 404);
  if (account.status !== "removed") throw new SourceWriteRefused("account_conflict", "The account is in the source again.", 409);
  // A lock, or a removal by the source, observed after the full snapshot: only the next full snapshot settles it, so a
  // move to Core never undoes a lock that snapshot did not see.
  if (!account.settled)
    throw new SourceWriteRefused("account_conflict", "The source reported the account after its last full snapshot.", 409);
  const expired = settlement.reason === "expired";
  const history = {
    db: tx,
    userId: account.id,
    uid: account.uid,
    mail: account.mail,
    displayName: account.display_name,
    previousProvider: source === "freeipa" ? ("ipa" as const) : ("local" as const),
    previousProfile: account.profile,
  };
  if (settlement.action === "purge") {
    await session.revokeAllForUserInTransaction(tx, account.id);
    await writeDeletedAccountAudit({
      ...history,
      reason: expired ? "ipa_expired_deleted" : "sync_out_of_scope_deleted",
      meta: { reason: settlement.reason, source },
    });
    await tx`DELETE FROM auth.users WHERE id = ${account.id}::uuid`;
    return;
  }
  await moveToCore(tx, source, account.id, settlement.profile, settlement.reason, accountExpires);
  // The account's lifecycle history, as for every account that leaves its directory.
  await writeDeletedAccountAudit({
    ...history,
    reason: expired ? "ipa_expired_demoted" : "sync_out_of_scope_demoted",
    meta: { reason: settlement.reason, source, targetProfile: settlement.profile, accountExpiresAt: accountExpires?.toISOString() ?? null },
  });
};

/**
 * Applies a snapshot as the source's writer, with its generation; a final one also replaces the names and ID ranges
 * the source knows and settles its observation time.
 */
const applySnapshot = async (
  tx: TransactionSQL,
  source: string,
  snapshot: Pick<
    z.infer<typeof SourceSyncInputSchema>,
    "generation" | "observedAt" | "final" | "accounts" | "groups" | "memberships" | "knownNames" | "idRanges"
  >,
  limits: IpaDestructionGuardLimits | undefined,
) => {
  const [advanced] = await tx`UPDATE auth.sources SET sync_generation = ${snapshot.generation}
    WHERE id = ${source} AND sync_generation < ${snapshot.generation} RETURNING id`;
  if (!advanced) throw new SourceWriteRefused("stale_generation", "Core already applied a newer snapshot of this source.", 409);
  const written = await applySourceSnapshot(tx, {
    source,
    observedAt: snapshot.observedAt,
    final: snapshot.final,
    accounts: snapshot.accounts,
    groups: snapshot.groups,
    memberships: snapshot.memberships,
    ...(limits ? { limits } : {}),
  });
  if (snapshot.final) {
    const names = snapshot.knownNames ?? [];
    await lockHandles(tx);
    // A reservation the source has not created after a whole snapshot cycle, or one it now reports, is released.
    await tx`DELETE FROM auth.handle_reservations WHERE source = ${source} AND account_id IS NULL
      AND (handle = ANY(${tx.array(names, "text")})
        OR created_at < (SELECT final_observed_at FROM auth.sources WHERE id = ${source}))`;
    await tx`DELETE FROM auth.source_names WHERE source = ${source}`;
    if (names.length)
      await tx`INSERT INTO auth.source_names (source, name)
        SELECT ${source}, name FROM unnest(${tx.array(names, "text")}) AS name ON CONFLICT DO NOTHING`;
    if (snapshot.idRanges) {
      await tx`DELETE FROM auth.source_id_ranges WHERE source = ${source}`;
      for (const range of snapshot.idRanges)
        await tx`INSERT INTO auth.source_id_ranges (source, first_id, last_id)
          VALUES (${source}, ${range.first}, ${range.last}) ON CONFLICT (source, first_id) DO UPDATE SET last_id = EXCLUDED.last_id`;
    }
    await tx`UPDATE auth.sources SET final_observed_at = ${snapshot.observedAt}::timestamptz WHERE id = ${source}`;
  }
  return written;
};

/** A takeover's own refusals; every other refusal is a `SourceWriteRefused`. */
class TakeoverRefused extends Error {
  constructor(
    readonly code: "changed_after_read" | "too_large_for_one_attempt" | "pending_requests",
    message: string,
    readonly details: { size?: SourceTakeoverSize; pendingRequests?: number } = {},
  ) {
    super(message);
  }
}

/** Core's open account requests would wait for a decision no one can take once the application owns the source. */
const pendingRequests = (count: number) =>
  new TakeoverRefused(
    "pending_requests",
    `Core has ${count} open account requests; accept or deny them in Core first, then start the takeover again.`,
    { pendingRequests: count },
  );

/** Core keeps only the SHA-256 of a switch ticket; the token itself is shown once, to the administrator. */
export const switchTicketId = (token: string) => createHash("sha256").update(token).digest("hex");

/** The ticket `t` is still valid: its administrator is what issuing required and did not sign out everywhere since. */
const ticketValidSql = (source: string, ticketId: string) => sql`t.id = ${ticketId} AND t.source = ${source} AND t.expires_at > now()
  AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = t.issued_by AND u.auth_epoch = t.auth_epoch AND ${adminSql("u")}
    AND u.status = 'active' AND (u.account_expires IS NULL OR u.account_expires > now()))`;

/** Who started a takeover, as Core's audit names an agent: the person as the actor, the service account beside it. */
const starterActor = (startedBy: SourceTakeoverStarter | null) => (startedBy?.userId ? { actor: { userId: startedBy.userId } } : {});
const starterMetadata = (startedBy: SourceTakeoverStarter | null) =>
  startedBy?.serviceAccountId ? { actorKind: "service_account", serviceAccountId: startedBy.serviceAccountId } : {};

/** What a takeover refuses before it writes: a change of access or administrators, or what it cannot carry. */
const takeoverDifferences = (preview: SourcePreview) => {
  const differences = {
    // A new account brings its groups; only accounts Core holds can lose or gain access by the takeover.
    access: preview.access.filter((change) => change.account !== null).length,
    admins: preview.admins.granted.length + preview.admins.revoked.length,
    groupsWithGrants: preview.groups.deleted.filter((group) => group.grants > 0).length,
    unportable: preview.groups.deleted.filter((group) => !group.portable).length,
    conflicts: preview.conflicts.length,
  };
  const named = Object.entries(differences).filter(([, count]) => count > 0);
  return named.length ? named.map(([kind, count]) => `${kind} ${count}`).join(", ") : null;
};

/**
 * One attempt of a takeover, in one transaction: Core's administrator lock and the source's exclusive lock first, so
 * no other writer of the source, administrator change or Core directory write runs meanwhile. It checks the ticket,
 * the reservation and the snapshot, makes the application the owner, applies the snapshot as its first final one with
 * the administrator step, and checks again that access, the code policy and administrators did not change.
 */
const attemptTakeover = async (
  tx: TransactionSQL,
  params: {
    source: string;
    ticketId: string;
    request: SourceTakeoverInput;
    limits: IpaDestructionGuardLimits;
    startedBy: SourceTakeoverStarter | null;
  },
): Promise<SourceTakeoverResult> => {
  const { source, request } = params;
  await lockAdmins(tx);
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.source:' || ${source}, 0))`;
  const [state] = await tx<{ app_owned: boolean; reserved: boolean }[]>`SELECT app_owned,
      reserved_generation = ${request.generation} AND reserved_observed_at = ${request.observedAt}::timestamptz AS reserved
    FROM auth.sources WHERE id = ${source}`;
  if (!state) throw new SourceWriteRefused("account_source_not_owner", "Core has no account source for this application.", 403);
  if (state.app_owned) return { outcome: "already_switched" };
  const [ticket] = await tx<{ issued_by: string; fingerprint: string }[]>`DELETE FROM auth.source_switch_tickets t
    WHERE ${ticketValidSql(source, params.ticketId)} RETURNING t.issued_by, t.fingerprint`;
  if (!ticket) throw new SourceWriteRefused("ticket_invalid", "The ticket is unknown, used, expired, or its administrator changed.", 403);
  if (!state.reserved)
    throw new TakeoverRefused("changed_after_read", "Core reserved another snapshot of this source since; read the directory again.");
  const running = await tx<{ operation: string }[]>`SELECT operation FROM auth.source_operations WHERE source = ${source} LIMIT 1`;
  if (running.length)
    throw new SourceWriteRefused(
      "account_conflict",
      "Core has directory operations of this source in progress; let them finish, then confirm again.",
      409,
    );
  const before = await listUsableAdmins(tx);
  const preview = await previewSnapshot(tx, source, request);
  if (preview.takeover.budgetMs > preview.takeover.maxBudgetMs) throw tooLarge(preview.takeover);
  if (preview.pendingRequests) throw pendingRequests(preview.pendingRequests);
  const differences = takeoverDifferences(preview);
  if (differences) {
    // An account the source changed after the snapshot's observation may be the reason; the next read includes it.
    const [newer] = await tx`SELECT 1 FROM auth.users WHERE source = ${source}
      AND GREATEST(status_observed_at, source_observed_at) > ${request.observedAt}::timestamptz LIMIT 1`;
    if (newer)
      throw new TakeoverRefused("changed_after_read", `An account changed after the directory was read (${differences}); read it again.`);
    throw new SourceWriteRefused("account_conflict", `The takeover would change what Core holds: ${differences}.`, 409);
  }
  if (preview.fingerprint !== ticket.fingerprint)
    throw new SourceWriteRefused("ticket_invalid", "The preview changed since the administrator confirmed it; confirm it again.", 403);
  await tx`UPDATE auth.sources SET app_owned = true WHERE id = ${source}`;
  await writeAs(tx, source);
  const written = await applySnapshot(tx, source, { ...request, final: true }, params.limits);
  const { result } = written;
  if (result.conflicts.length)
    throw new SourceWriteRefused("account_conflict", `Core could not apply ${result.conflicts.length} entries of the snapshot.`, 409);
  if (result.accounts.skipped) {
    // Before the takeover no account of the source carries a later observation than the reservation.
    log.error("A takeover skipped accounts", { source, skipped: result.accounts.skipped });
    throw new SourceWriteRefused("account_conflict", "Core skipped accounts of the snapshot.", 409);
  }
  const protectedAdmins = await adminStep(tx, source, written.adminReports, before);
  const after = await previewSnapshot(tx, source, request);
  if (after.access.length || after.codePolicy.length || after.admins.granted.length || after.admins.revoked.length) {
    log.error("A takeover changed access", {
      source,
      access: after.access.length,
      codePolicy: after.codePolicy.length,
      admins: after.admins.granted.length + after.admins.revoked.length,
    });
    throw new SourceWriteRefused("account_conflict", "Access would differ after the takeover.", 409);
  }
  await audit.record(
    {
      action: "accounts.source.switch",
      outcome: "allowed",
      ...starterActor(params.startedBy),
      target: { type: "account_source", id: source },
      metadata: {
        ...starterMetadata(params.startedBy),
        confirmedBy: ticket.issued_by,
        app: source,
        fingerprint: preview.fingerprint,
        accounts: result.accounts,
        groups: result.groups,
        memberships: result.memberships,
      },
    },
    tx,
  );
  return { outcome: "switched", result: { ...result, protectedAdmins }, fingerprint: preview.fingerprint };
};

const tooLarge = (size: SourceTakeoverSize) =>
  new TakeoverRefused(
    "too_large_for_one_attempt",
    `The snapshot has ${size.accounts} accounts and ${size.groups} groups; one takeover attempt would need ${Math.ceil(size.budgetMs / 1000)} s and may hold Core's administrator lock at most ${size.maxBudgetMs / 1000} s. A retry ends the same.`,
    { size },
  );

/**
 * Write side of an account source. The calling application is the source: it declares
 * `platformPermissions: ["accounts:source"]`, and Core accepts its writes once the operator made it the owner.
 * Core keeps identity rules: one handle namespace for every source, email never selects an account,
 * an older observation never overwrites a newer one, and omissions pass Core's destruction limits.
 */
export const accountSource = {
  /**
   * Whether Core accepts this source's writes, the generation of the last applied snapshot, and, while the source owns
   * its accounts, the generation and observation time Core issues for the next snapshot. A source reads its directory
   * only while it owns the source, and only after this call; every write still checks ownership itself.
   */
  status: (): Promise<Result<SourceStatus, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      // One issuer for every replica: each call reserves a unique generation above every issued or applied one, and an
      // observation time that increases even when the database clock steps back. The row lock orders the callers.
      // The time is also above every observation stored on the source's accounts, such as a lock Core wrote with its
      // clock, so the next snapshot can always change them. Owned means a reservation was made: the update reads
      // app_owned on the latest row, also after a switch.
      const [row] = await begin(
        (tx) => tx<{ owned: boolean; generation: string; next: string | null; observed_at: string | null }[]>`
        WITH reserved AS (
          UPDATE auth.sources SET reserved_generation = GREATEST(reserved_generation, sync_generation) + 1,
            reserved_observed_at = GREATEST(reserved_observed_at + interval '1 microsecond', clock_timestamp(),
              (SELECT max(GREATEST(u.status_observed_at, u.source_observed_at)) + interval '1 microsecond'
                FROM auth.users u WHERE u.source = ${source}))
          WHERE id = ${source} AND app_owned
          RETURNING reserved_generation, reserved_observed_at)
        SELECT r.reserved_generation IS NOT NULL AS owned, s.sync_generation::text AS generation, r.reserved_generation::text AS next,
          to_char(r.reserved_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at
        FROM auth.sources s LEFT JOIN reserved r ON true WHERE s.id = ${source}`,
      );
      if (!row) throw new SourceWriteRefused("account_source_not_owner", "This application does not own an account source in Core.", 403);
      return {
        owned: row.owned,
        generation: Number(row.generation),
        next: row.next !== null && row.observed_at !== null ? { generation: Number(row.next), observedAt: row.observed_at } : null,
      };
    }),

  /**
   * One page of this source's removed accounts: those a final snapshot left out or `remove` ended, by account ID after
   * `after`, at most as many as one snapshot carries. `next` continues the list; null ends it.
   */
  removed: (input: unknown = {}): Promise<Result<{ accounts: SourceRemovedAccount[]; next: string | null }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { after } = parse(SourceRemovedQuerySchema, input);
      const limit = ACCOUNT_SOURCE_LIMITS.accounts;
      const rows = await begin(async (tx) => {
        await ownSource(tx, source);
        return tx<SourceRemovedAccount[]>`SELECT id AS account, external_id AS "externalId", uid AS handle, profile FROM auth.users
          WHERE source = ${source} AND status = 'removed' AND (${after ?? null}::uuid IS NULL OR id > ${after ?? null}::uuid)
          ORDER BY id LIMIT ${limit}`;
      });
      return { accounts: [...rows], next: rows.length === limit ? (rows.at(-1)?.account ?? null) : null };
    }),

  /**
   * Settles one removed account by the source's rule, with the reason `expired` or `out_of_scope`: `return` makes it a
   * Core account with `profile` and Core's expiry, `purge` deletes it. Both sign it out everywhere and keep its
   * lifecycle history. Core refuses with `stale_generation` once a snapshot newer than `generation` was applied, with
   * `account_conflict` when the account is no longer removed or the source reported it after its last full snapshot, and
   * with `email_taken` when a Core account uses its email.
   */
  settle: (input: unknown): Promise<Result<{ settled: true }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const settlement = parse(SourceSettleInputSchema, input);
      // Settings read on the shared pool, never while this transaction holds a connection.
      const accountExpires = settlement.action === "return" ? await resolveDefaultLocalAccountExpiry(settlement.profile) : null;
      await writeWithAdmins(source, (tx) => settleRemoved(tx, source, settlement, accountExpires));
      return { settled: true as const };
    }),

  /** Reserves a handle for this source before it creates the entry; `handle_taken` carries a free suggestion. */
  reserveHandle: (input: unknown): Promise<Result<{ handle: string; reservation?: string }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const request = parse(ReserveHandleInputSchema, input);
      return begin(async (tx) => {
        await ownSource(tx, source);
        if (request.account) {
          // Locked before the handle lock: the reservation's foreign key check would otherwise wait for it afterwards.
          const [own] = await tx`SELECT 1 FROM auth.users WHERE id = ${request.account}::uuid AND uid = ${request.handle} FOR SHARE`;
          if (!own) throw new SourceWriteRefused("invalid_input", "An account reserves only its own username.", 400);
        }
        await lockHandles(tx);
        const [existing] = request.exclusive
          ? await tx`SELECT 1 FROM auth.handle_reservations WHERE kind = ${request.kind} AND handle = ${request.handle}`
          : [];
        if (existing || (await handleTaken(tx, { ...request, source }))) {
          const [free] = await tx<{ handle: string }[]>`SELECT ${request.handle} || n AS handle FROM generate_series(2, 99) n
            WHERE NOT EXISTS (SELECT 1 FROM auth.users WHERE uid = ${request.handle} || n)
              AND NOT EXISTS (SELECT 1 FROM auth.groups WHERE name = ${request.handle} || n)
              AND NOT EXISTS (SELECT 1 FROM auth.handle_reservations WHERE handle = ${request.handle} || n)
              AND NOT EXISTS (SELECT 1 FROM auth.source_names WHERE name = ${request.handle} || n)
            ORDER BY n LIMIT 1`;
          throw new HandleTaken(free?.handle);
        }
        await tx`INSERT INTO auth.handle_reservations (kind, handle, source, account_id)
          VALUES (${request.kind}, ${request.handle}, ${source}, ${request.account ?? null}::uuid) ON CONFLICT DO NOTHING`;
        if (request.exclusive) {
          const [reserved] = await tx<{ reservation: string }[]>`SELECT
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS reservation
            FROM auth.handle_reservations WHERE kind = ${request.kind} AND handle = ${request.handle} AND source = ${source}`;
          if (!reserved) throw new Error("The exclusive reservation could not be confirmed");
          return { handle: request.handle, reservation: reserved.reservation };
        }
        return { handle: request.handle };
      });
    }),

  /** Releases this source's unused handle after a definite creation refusal. Account-bound reservations stay with their account. */
  releaseHandle: (input: unknown): Promise<Result<{ released: true }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const request = parse(ReleaseHandleInputSchema, input);
      await begin(async (tx) => {
        await ownSource(tx, source);
        await lockHandles(tx);
        await tx`DELETE FROM auth.handle_reservations WHERE kind = ${request.kind} AND handle = ${request.handle}
          AND source = ${source} AND account_id IS NULL AND created_at = ${request.reservation}::timestamptz`;
      });
      return { released: true as const };
    }),

  /**
   * Whether any Cloud account, of any source, uses this email. A source checks it before it creates an account for a
   * person without one: an email proves no identity, so it never links the request to that account. The answer stays
   * on the server; a public page never tells whether an account exists.
   */
  emailTaken: (input: unknown): Promise<Result<{ taken: boolean }, AccountSourceError>> =>
    run(async () => {
      sourceId();
      const { email } = parse(SourceEmailQuerySchema, input);
      const [row] = await begin((tx) => tx`SELECT 1 FROM auth.users WHERE lower(btrim(mail)) = ${normalizeAccountEmail(email)} LIMIT 1`);
      return { taken: !!row };
    }),

  /**
   * The Core account that holds the source's entry, or null. A source that cannot tell whether a takeover committed,
   * for example after its process stopped, compares it with the account it moved; it never creates an account.
   */
  accountOf: (input: unknown): Promise<Result<{ account: string | null }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { externalId } = parse(SourceAccountRefSchema, input);
      const [row] = await begin(
        (tx) => tx<{ id: string }[]>`SELECT id FROM auth.users WHERE source = ${source} AND external_id = ${externalId}`,
      );
      return { account: row?.id ?? null };
    }),

  /**
   * The source's entry that a Core account holds, by its external ID, or null when the account belongs to Core or to
   * another source, and whether the source owns its accounts now. A source that keeps facts of its own by external ID
   * reads them for the signed-in person with it, on every request: one read, unlike `status()`, which reserves a
   * generation.
   */
  externalIdOf: (input: unknown): Promise<Result<SourceAccountBinding, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { account } = parse(SourceCoreAccountRefSchema, input);
      const [row] = await begin(
        (tx) =>
          tx<
            {
              external_id: string | null;
              provider: "local" | "ipa" | null;
              profile: "user" | "guest" | null;
              active: boolean | null;
              owned: boolean;
              generation: string;
              categories: Record<string, string> | null;
            }[]
          >`
        SELECT u.external_id, u.provider, u.profile, s.app_owned AS owned, s.sync_generation::text AS generation,
          (u.status = 'active' AND (u.account_expires IS NULL OR u.account_expires > now())) AS active,
          (SELECT json_object_agg(key, value) FROM settings.entries
            WHERE key IN ('user.category.guest.enabled', 'user.category.login.enabled', 'user.category.freeipa.enabled')) AS categories
        FROM auth.sources s
        LEFT JOIN auth.users u ON u.id = ${account}::uuid AND u.source = s.id
        WHERE s.id = ${source}`,
      );
      const generation = Number(row?.generation ?? 0);
      const owned = row?.owned === true;
      if (!row?.external_id || !row.provider || !row.profile) return { externalId: null, profile: null, usable: false, owned, generation };
      const category = accountCategory({ provider: row.provider, profile: row.profile });
      const enabled = await decodeAccountCategoryEnabled(row.categories?.[`user.category.${category}.enabled`] ?? null);
      return { externalId: row.external_id, profile: row.profile, usable: row.active === true && enabled, owned, generation };
    }),

  /**
   * What applying a complete snapshot would change, by account: access groups, the code policy's FreeIPA groups,
   * administrators, removed accounts and deleted groups. Writes nothing and needs no ownership, so a source compares
   * before the operator's switch makes it the owner. One read-only transaction sees one state of Core.
   */
  preview: (input: unknown): Promise<Result<SourcePreview, AccountSourceError>> =>
    run(async () => {
      // background work, as a full snapshot: no budget for the whole call, see SOURCE_CALL_BUDGET_MS
      const source = sourceId();
      const snapshot = parse(SourcePreviewInputSchema, input);
      unique(
        snapshot.accounts.map((account) => account.externalId),
        "account external ID",
      );
      unique(
        snapshot.accounts.map((account) => account.handle),
        "account handle",
      );
      unique(
        snapshot.groups.map((group) => group.externalId),
        "group external ID",
      );
      unique(
        snapshot.groups.map((group) => group.handle),
        "group handle",
      );
      return sql.begin(async (tx) => {
        await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
        // A read waits only behind a schema change; that wait ends as every lock wait of a source call does.
        await tx`SELECT set_config('lock_timeout', ${`${SOURCE_CALL_BUDGET_MS}ms`}, true)`;
        return previewSnapshot(tx, source, snapshot);
      });
    }, null),

  /**
   * Reserves the generation and observation time of a takeover's snapshot, as `status` does for an owner: the source
   * reads its directory after this call. `switched` when the source already owns its accounts.
   */
  reserveTakeover: (): Promise<Result<SourceTakeoverReservation, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const [row] = await begin(
        (tx) => tx<{ generation: string | null; observed_at: string | null }[]>`
        WITH reserved AS (
          UPDATE auth.sources SET reserved_generation = GREATEST(reserved_generation, sync_generation) + 1,
            reserved_observed_at = GREATEST(reserved_observed_at + interval '1 microsecond', clock_timestamp(),
              (SELECT max(GREATEST(u.status_observed_at, u.source_observed_at)) + interval '1 microsecond'
                FROM auth.users u WHERE u.source = ${source}))
          WHERE id = ${source} AND NOT app_owned
          RETURNING reserved_generation, reserved_observed_at)
        SELECT r.reserved_generation::text AS generation,
          to_char(r.reserved_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at
        FROM auth.sources s LEFT JOIN reserved r ON true WHERE s.id = ${source}`,
      );
      if (!row) throw new SourceWriteRefused("account_source_not_owner", "Core has no account source for this application.", 403);
      // The update reads app_owned on the latest row: no reservation means the source owns its accounts.
      if (row.generation === null || row.observed_at === null) return { switched: true as const };
      return { switched: false as const, generation: Number(row.generation), observedAt: row.observed_at };
    }),

  /**
   * Makes this application the owner of its source and applies its first final snapshot, in one transaction under
   * Core's administrator lock: the switch release's takeover. `input.ticket` is the token an administrator got on
   * Core's confirmation page for the preview's `fingerprint`; `startedBy` names who started the takeover, for the
   * audit record. Core checks the size and the ticket first, without a lock and within a source call's budget: when one
   * attempt would need longer than it may hold Core's administrator lock, it refuses with `too_large_for_one_attempt`
   * and keeps the ticket. One attempt lasts at most its size's budget. See `AccountSourceTakeoverError` for what to
   * retry.
   */
  takeOverSource: async (
    input: unknown,
    startedBy: SourceTakeoverStarter | null = null,
  ): Promise<Result<SourceTakeoverResult, AccountSourceTakeoverError>> => {
    const outcome: { refused?: TakeoverRefused } = {};
    const done = await run(async (): Promise<SourceTakeoverResult | null> => {
      const source = sourceId();
      const request = parse(SourceTakeoverInputSchema, input);
      unique(
        request.accounts.map((account) => account.externalId),
        "account external ID",
      );
      unique(
        request.accounts.map((account) => account.handle),
        "account handle",
      );
      unique(
        request.groups.map((group) => group.externalId),
        "group external ID",
      );
      unique(
        request.groups.map((group) => group.handle),
        "group handle",
      );
      const ticketId = switchTicketId(request.ticket);
      try {
        // The snapshot alone is a lower bound of the size: a snapshot that cannot fit is refused before Core reads.
        const least = takeoverSize(request.accounts.length, request.groups.length);
        if (least.budgetMs > least.maxBudgetMs) throw tooLarge(least);
        // Without a lock, from waiting for a connection through its end within a source call's budget: the size, open
        // account requests and the ticket decide before the attempt waits for anyone. A check that runs out of the budget
        // gives up its connection wait or is cancelled, so nothing of it runs on after the answer. The attempt checks
        // the source, the ticket and the snapshot again under its locks; the destruction limits stay as read here.
        const checked = await callDeadline.run(performance.now() + SOURCE_CALL_BUDGET_MS, () =>
          begin(async (tx) => {
            await tx`SET TRANSACTION READ ONLY`;
            const [owned] = await tx<{ app_owned: boolean }[]>`SELECT app_owned FROM auth.sources WHERE id = ${source}`;
            if (owned?.app_owned) return null;
            const preview = await previewSnapshot(tx, source, request);
            if (preview.takeover.budgetMs > preview.takeover.maxBudgetMs) throw tooLarge(preview.takeover);
            if (preview.pendingRequests) throw pendingRequests(preview.pendingRequests);
            // Owner and ticket in one statement: a takeover with the same ticket that committed meanwhile is done, not
            // a ticket that became invalid.
            const [final] = await tx<{ owned: boolean; ticket: boolean }[]>`SELECT s.app_owned AS owned,
                EXISTS (SELECT 1 FROM auth.source_switch_tickets t WHERE ${ticketValidSql(source, ticketId)}) AS ticket
              FROM auth.sources s WHERE s.id = ${source}`;
            if (final?.owned) return null;
            if (!final?.ticket)
              throw new SourceWriteRefused("ticket_invalid", "The ticket is unknown, used, expired, or its administrator changed.", 403);
            return { size: preview.takeover, limits: await destructionLimitsIn(tx, source) };
          }),
        );
        if (checked === null) return { outcome: "already_switched" as const };
        const { size, limits } = checked;
        return await callDeadline.run(performance.now() + size.budgetMs, () =>
          begin((tx) => attemptTakeover(tx, { source, ticketId, request, limits, startedBy })),
        );
      } catch (error) {
        if (error instanceof TakeoverRefused) {
          // Passing, decided by the size alone, or waiting for decisions in Core: the ticket stays.
          outcome.refused = error;
          return null;
        }
        if (budgetEnded(error) || !(error instanceof SourceWriteRefused)) throw error;
        // Final: the ticket is used up, with its own deadline, as the attempt's may have ended. A cleanup that fails
        // does not turn the refusal into a passing one: the caller still gets it, and the ticket expires on its own.
        try {
          await callDeadline.run(performance.now() + SOURCE_CALL_BUDGET_MS, () =>
            begin(async (tx) => {
              await tx`DELETE FROM auth.source_switch_tickets WHERE id = ${ticketId}`;
              await audit.record(
                {
                  action: "accounts.source.switch",
                  outcome: "denied",
                  ...starterActor(startedBy),
                  target: { type: "account_source", id: source },
                  metadata: { ...starterMetadata(startedBy), app: source, code: error.code, reason: error.message },
                },
                tx,
              );
            }),
          );
        } catch (cleanup) {
          log.error("A refused takeover kept its ticket", { source, code: error.code, ...failure(cleanup) });
        }
        throw error;
      }
    }, null);
    const takeover = outcome.refused;
    if (takeover) return fail({ code: takeover.code, message: takeover.message, status: 409, ...takeover.details });
    if (!done.ok) return done;
    if (!done.data) throw new Error("A takeover ended without an outcome");
    return ok(done.data);
  },

  /** Applies one snapshot; see SourceSyncInputSchema for the rules of `generation` and `final`. */
  sync: (input: unknown): Promise<Result<SourceSyncResult, AccountSourceError>> =>
    run(async () => {
      // background work: no budget for the whole call, see SOURCE_CALL_BUDGET_MS
      const source = sourceId();
      const snapshot = parse(SourceSyncInputSchema, input);
      unique(
        snapshot.accounts.map((account) => account.externalId),
        "account external ID",
      );
      unique(
        snapshot.accounts.map((account) => account.handle),
        "account handle",
      );
      unique(
        snapshot.groups.map((group) => group.externalId),
        "group external ID",
      );
      unique(
        snapshot.groups.map((group) => group.handle),
        "group handle",
      );
      const limits = snapshot.final ? await destructionLimits(source) : undefined;
      const before = await begin((tx) => listUsableAdmins(tx));
      const applied = await begin(async (tx) => {
        await ownSource(tx, source);
        return applySnapshot(tx, source, snapshot, limits);
      });
      // Administrator reports run after the account commit, as Core's own directory sync does.
      const protectedAdmins = await finishAdmins(source, applied.adminReports, before);
      return { ...applied.result, protectedAdmins };
    }, null),

  /** One account changed in the source; `groups`, when given, replaces its memberships in source groups. */
  upsert: (input: unknown): Promise<Result<SourceSyncResult, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const change = parse(SourceUpsertInputSchema, input);
      const applied = await writeWithAdmins(
        source,
        async (tx, adminAccounts) => {
          await ownSource(tx, source);
          return applySourceSnapshot(tx, {
            source,
            observedAt: change.observedAt,
            final: false,
            accounts: [change.account],
            groups: [],
            memberships: change.groups ? [...new Set(change.groups)].map((group) => ({ group, account: change.account.externalId })) : null,
            lockAlso: adminAccounts,
          });
        },
        (written) => written.adminReports,
      );
      return { ...applied.value.result, protectedAdmins: applied.protectedAdmins };
    }),

  /** Replaces only an existing account's complete flat memberships, ordered independently of account fields. */
  setMemberships: (input: unknown): Promise<Result<{ applied: boolean; conflicts: SourceConflict[] }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const change = parse(SourceMembershipsInputSchema, input);
      return begin(async (tx) => {
        await ownSource(tx, source);
        const [account] = await tx<{ id: string; status: string }[]>`SELECT id, status FROM auth.users
          WHERE source = ${source} AND external_id = ${change.externalId} FOR NO KEY UPDATE`;
        if (!account || account.status === "removed")
          return {
            applied: false,
            conflicts: [{ kind: "membership" as const, externalId: change.externalId, code: "unknown_account" as const }],
          };
        // The current groups too: a group removal waits for this write instead of deadlocking on its membership rows.
        const locked = await tx<{ id: string; name: string; external_id: string }[]>`SELECT id, name, external_id FROM auth.groups
          WHERE source = ${source} AND (external_id = ANY(${tx.array(change.groups, "text")})
            OR id IN (SELECT group_id FROM auth.user_groups_v2 WHERE user_id = ${account.id}::uuid))
          ORDER BY id FOR KEY SHARE`;
        const groups = locked.filter((group) => change.groups.includes(group.external_id));
        const found = new Set(groups.map((group) => group.external_id));
        const conflicts: SourceConflict[] = change.groups
          .filter((id) => !found.has(id))
          .map((externalId) => ({ kind: "membership", externalId, code: "unknown_group" }));
        if (conflicts.length) return { applied: false, conflicts };
        const [updated] = await tx`UPDATE auth.users SET memberships_observed_at = ${change.observedAt}::timestamptz
          WHERE id = ${account.id}::uuid AND COALESCE(memberships_observed_at, source_observed_at) <= ${change.observedAt}::timestamptz RETURNING id`;
        if (!updated) return { applied: false, conflicts: [] };
        await applyMembershipDiff(
          tx,
          source,
          [account.id],
          groups.map((group) => ({ userId: account.id, groupId: group.id, name: group.name })),
        );
        return { applied: true, conflicts: [] };
      });
    }),

  /** One group created or changed in the source; its memberships stay as they are. */
  upsertGroup: (input: unknown): Promise<Result<SourceSyncResult, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const change = parse(SourceGroupUpsertInputSchema, input);
      const applied = await begin(async (tx) => {
        await ownSource(tx, source);
        return applySourceSnapshot(tx, {
          source,
          observedAt: change.observedAt,
          final: false,
          accounts: [],
          groups: [change.group],
          memberships: null,
        });
      });
      return { ...applied.result, protectedAdmins: [] };
    }),

  /**
   * One group removed in the source, with its memberships and access grants. `removed` is false when Core has no such
   * group or wrote it from a later observation; a later observation keeps the group.
   */
  removeGroup: (input: unknown): Promise<Result<{ removed: boolean }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { externalId, observedAt } = parse(SourceGroupRemoveInputSchema, input);
      return begin(async (tx) => {
        await ownSource(tx, source);
        // A snapshot that would create the group either commits first, so the row is found, or reads the tombstone.
        await lockSourceGroups(tx, source);
        // Older writers may hold a second row of the external ID for a moment, for example during a rename.
        const rows = await tx<{ id: string; name: string; newer: boolean }[]>`SELECT id, name,
            source_observed_at > ${observedAt}::timestamptz AS newer
          FROM auth.groups WHERE source = ${source} AND external_id = ${externalId} ORDER BY id FOR UPDATE`;
        if (rows.some((row) => row.newer)) return { removed: false };
        await tx`INSERT INTO auth.source_group_tombstones (source, external_id, observed_at)
          VALUES (${source}, ${externalId}, ${observedAt}::timestamptz)
          ON CONFLICT (source, external_id) DO UPDATE SET observed_at = GREATEST(auth.source_group_tombstones.observed_at, EXCLUDED.observed_at)`;
        if (!rows.length) return { removed: false };
        if (source === "freeipa")
          // Older readers resolve FreeIPA groups by name.
          await tx`DELETE FROM auth.ipa_user_effective_groups WHERE group_name = ANY(${tx.array(
            rows.map((row) => row.name),
            "text",
          )}) AND user_id IN (SELECT id FROM auth.users WHERE source = ${source})`;
        await tx`DELETE FROM auth.groups WHERE id = ANY(${tx.array(
          rows.map((row) => row.id),
          "uuid",
        )})`;
        return { removed: true };
      });
    }),

  /** What a group of this source opens in Cloud, for example to name it before the group is removed; null when Core has no such group. */
  groupAccess: (input: unknown): Promise<Result<SourceGroupAccess | null, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { externalId } = parse(SourceGroupRefSchema, input);
      const [row] = await begin(
        (tx) => tx<{ grants: number; apps: SourceGroupAccess["apps"] }[]>`
          SELECT (SELECT count(*)::int FROM auth.access a WHERE a.group_id = g.id) AS grants,
            COALESCE((SELECT json_agg(json_build_object('id', o.app_id, 'manages', o.manages) ORDER BY NOT o.manages, o.app_id)
              FROM (SELECT j.app_id, BOOL_OR(a.permission = 'admin') AS manages
                FROM auth.access a JOIN auth.app_access j ON j.access_id = a.id WHERE a.group_id = g.id GROUP BY j.app_id) o
            ), '[]'::json) AS apps
          FROM auth.groups g WHERE g.source = ${source} AND g.external_id = ${externalId}`,
      );
      if (!row) return null;
      return { grants: row.grants, apps: typeof row.apps === "string" ? JSON.parse(row.apps) : row.apps };
    }),

  /**
   * Whether a change that takes memberships, or the scope they give, from these accounts of the source must wait:
   * `remove_admin_first` names the ones that are usable Cloud administrators. Core does not hold the answer.
   */
  adminGuard: (input: unknown): Promise<Result<SourceAdminGuardResult, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { externalIds } = parse(SourceAdminGuardInputSchema, input);
      const accounts = await begin(async (tx) => {
        await lockAdminsShared(tx);
        const admins = (await listUsableAdmins(tx)).filter((admin) => admin.source === source).map((admin) => admin.id);
        if (!admins.length || !externalIds.length) return [];
        return tx<{ externalId: string; handle: string; displayName: string | null }[]>`
          SELECT external_id AS "externalId", uid AS handle, display_name AS "displayName" FROM auth.users
          WHERE source = ${source} AND id = ANY(${tx.array(admins, "uuid")}) AND external_id = ANY(${tx.array(externalIds, "text")})
          ORDER BY uid, external_id`;
      });
      return accounts.length ? { outcome: "remove_admin_first" as const, accounts } : { outcome: "allowed" as const };
    }),

  /**
   * Moves one account between Core and this source and signs it out everywhere in the same transaction.
   * `takeover` uses Core's ticket once; `return` makes an account of this source a Core account again.
   */
  changeSource: (input: unknown): Promise<Result<{ accountId: string }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const change = parse(SourceChangeInputSchema, input);
      if (change.direction === "return") {
        const accountExpires = await resolveDefaultLocalAccountExpiry(change.profile);
        const given = await writeWithAdmins(source, (tx) => giveBack(tx, source, change, accountExpires));
        return { accountId: given.value };
      }
      const taken = await writeWithAdmins(
        source,
        (tx, adminAccounts) => takeOver(tx, source, change, adminAccounts),
        (result) => result.adminReports,
      );
      return { accountId: taken.value.accountId };
    }),

  /**
   * A ticket for the signed-in person's own request to move into this source; it lasts until it is used, dropped or
   * the person's sign-in epoch changes. Needs a browser sign-in from the last ten minutes, else `reauthenticate`.
   */
  ticketForRequest: (signIn: SourceTicketSignIn, input: unknown): Promise<Result<{ ticket: string }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { request } = parse(SourceRequestTicketInputSchema, input);
      return begin(async (tx) => {
        // The sign-in's epoch holds until the ticket is stored: a sign-out everywhere waits or comes first.
        await lockAccounts(tx, { [signIn.userId]: "share" });
        await requireRecentWebSession(tx, signIn, LASTING_ACCESS_SIGN_IN_SECONDS, rejectSignIn);
        const ticket = await issueTicket(tx, { account: signIn.userId, source, issuedBy: null, request });
        await audit.record(
          {
            action: "accounts.source.ticket_issued",
            outcome: "allowed",
            actor: { userId: signIn.userId },
            target: { type: "account", id: signIn.userId },
            metadata: { source, kind: "request", request },
          },
          tx,
        );
        return { ticket };
      });
    }),

  /** Drops an unused ticket of this source, for example when the person withdraws the request. */
  dropTicket: (input: unknown): Promise<Result<{ dropped: true }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { ticket } = parse(SourceTicketRefSchema, input);
      await begin((tx) => tx`DELETE FROM auth.source_change_tickets WHERE id = ${ticket}::uuid AND source = ${source}`);
      return { dropped: true as const };
    }),

  /** Signs the account out everywhere: sessions, tokens, phones and paired devices. */
  endSessions: (input: unknown): Promise<Result<{ ended: true }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const { externalId } = parse(SourceAccountRefSchema, input);
      await begin(async (tx) => {
        await ownSource(tx, source);
        const account = await accountOf(tx, source, externalId);
        await session.revokeAllForUserInTransaction(tx, account.id);
      });
      wakeIdentityAccessChanged();
      return { ended: true as const };
    }),

  /** Removes the account from sign-in; `purge` deletes it with an audit record of the deleted account. */
  remove: (input: unknown): Promise<Result<{ removed: true }, AccountSourceError>> =>
    run(async () => {
      const source = sourceId();
      const request: SourceRemoveInput = parse(SourceRemoveInputSchema, input);
      await writeWithAdmins(source, async (tx) => {
        await ownSource(tx, source);
        const account = await accountOf(tx, source, request.externalId);
        await session.revokeAllForUserInTransaction(tx, account.id);
        if (request.purge) {
          await writeDeletedAccountAudit({
            db: tx,
            userId: account.id,
            uid: account.uid,
            mail: account.mail,
            displayName: account.display_name,
            previousProvider: source === "freeipa" ? "ipa" : "local",
            previousProfile: account.profile,
            reason: "sync_out_of_scope_deleted",
            meta: { reason: "source_removed", source },
          });
          await tx`DELETE FROM auth.users WHERE id = ${account.id}::uuid`;
          return;
        }
        // After every observation and snapshot time before it, also when the clock is behind: a settlement tells the
        // removal apart from the snapshot.
        await tx`UPDATE auth.users SET status = 'removed', status_observed_at = ${lateMarkerSql(sql`status_observed_at`, source)}
          WHERE id = ${account.id}::uuid`;
        await tx`DELETE FROM auth.user_groups_v2 WHERE user_id = ${account.id}::uuid
          AND group_id IN (SELECT id FROM auth.groups WHERE source = ${source})`;
        if (source === "freeipa") {
          await tx`DELETE FROM auth.ipa_user_effective_groups WHERE user_id = ${account.id}::uuid AND group_name <> 'cloud:admin'`;
          await tx`UPDATE auth.user_ipa_data SET locked_at = (SELECT status_observed_at FROM auth.users WHERE id = ${account.id}::uuid)
            WHERE user_id = ${account.id}::uuid`;
        }
      });
      wakeIdentityAccessChanged();
      return { removed: true as const };
    }),
};
