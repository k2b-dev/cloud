import type { TransactionSQL } from "bun";
import { sql } from "../runtime/clients";
import { audit } from "./audit";
import { logger } from "./logging";
import { errorText } from "./logging/database-error";
import { toPgTextArray, toPgUuidArray } from "./postgres";
import { requireReadCommitted } from "./resource-end";
import { startRuntimeInterval } from "./runtime-lifecycle";
import { backgroundWork } from "./runtime-quiesce";
import {
  type AccountRow,
  type AccountsToEnd,
  type Attempt,
  accountsToEnd,
  entryOf,
  failed,
  isBlocked,
  keyEnded,
  type MissingAccount,
  nameOf,
  objectsToday,
  waitingAccounts,
  withBelongings,
} from "./service-account-takeover";

/** Whoever changes access waits while a package deletes its accounts, so each one is short. */
const ACCOUNTS_PER_PACKAGE = 10;
/**
 * Shorter than the second after which PostgreSQL looks for a deadlock and ends one side. So this job gives way, never the
 * person or the application on the other side.
 */
const LOCK_WAIT_MS = 500;
/** As in the takeover, for the functions of the application. They hold nothing that somebody else needs. */
const LOOKUP_IDLE_MS = 5_000;
/** From then on other people wait for this package. A request that changes access waits at most five seconds. */
const DELETION_IDLE_MS = 1_000;
const ATTEMPTS = 20;
const PAUSE_MS = 500;
/** So a pass ends soon if nothing works, for example because a right is missing or the application hangs. */
const FAILURES_PER_PASS = 3;
const AGAIN_AFTER_MS = 10 * 60_000;
const WHY = "The object no longer exists";
const log = logger("service-account-end");

/**
 * Deletes these accounts if their object is still missing, everything in one transaction. Returns how many it deleted.
 *
 * It names every account by its id and never uses `resourceEnded()`: another object can have the old reference today, with
 * accounts of its own.
 */
const endPackage = async (
  tx: TransactionSQL,
  { source }: AccountsToEnd,
  attempt: Attempt,
  accounts: readonly MissingAccount[],
): Promise<number> => {
  await requireReadCommitted(tx, "The end of service accounts");
  await tx`SELECT set_config('lock_timeout', ${`${LOCK_WAIT_MS}ms`}, true),
    set_config('idle_in_transaction_session_timeout', ${`${LOOKUP_IDLE_MS}ms`}, true)`;
  // The application answers before anything is locked that somebody else needs, so it can hang here without harm.
  const objects = await objectsToday(tx, source, attempt, [...new Set(accounts.map((account) => account.object_before))]);
  const missing = accounts.filter((account) => objects.get(account.object_before) === null);
  if (!missing.length) return 0;
  await tx`SELECT set_config('idle_in_transaction_session_timeout', ${`${DELETION_IDLE_MS}ms`}, true)`;
  // The deletion writes both tables. An open change of access holds the memberships in SHARE and can still wait for an
  // access, or for the app bar, whose trigger from an older Core locks one row for every removed access. So the memberships
  // come first. Without waiting, because new changes of access would queue up behind this transaction.
  await tx`LOCK TABLE auth.service_account_groups, auth.access IN ROW EXCLUSIVE MODE NOWAIT`;
  const locked = await tx<AccountRow[]>`
    SELECT a.id, a.name, a.status, a.resource_id AS object_before FROM auth.service_accounts a
    WHERE ${waitingAccounts(source, null)} AND (a.id, a.resource_id) IN (
      SELECT id, object FROM unnest(${toPgUuidArray(missing.map(({ id }) => id))}::uuid[],
        ${toPgTextArray(missing.map((account) => account.object_before))}::text[]) read(id, object))
    ORDER BY a.id FOR UPDATE OF a NOWAIT`;
  if (!locked.length) return 0;
  const ending = (await withBelongings(tx, locked)).map((account) => ({ ...account, name: nameOf(account) }));
  const ids = toPgUuidArray(ending.map(({ id }) => id));
  // The database keeps the name of a deleted account, so a title has to leave it before. Disabled, because the database
  // refuses a change of any other account at the reference of an object that has ended, and that can be another one of today.
  await tx`UPDATE auth.service_accounts a SET name = named.name, status = 'disabled'
    FROM unnest(${ids}::uuid[], ${toPgTextArray(ending.map(({ name }) => name))}::text[]) named(id, name) WHERE a.id = named.id`;
  await audit.recordMany(
    ending.flatMap((account) => [
      ...account.keys.filter((key) => key.live).map((key) => keyEnded(source, account, key, WHY)),
      entryOf(
        source,
        "service_account.delete",
        { type: "service_account", id: account.id, label: account.name },
        { serviceAccountId: account.id, why: WHY },
      ),
    ]),
    tx,
  );
  // Keys, access and memberships go with it.
  await tx`DELETE FROM auth.service_accounts WHERE id = ANY(${ids}::uuid[])`;
  return ending.length;
};

/** Why a package failed, as an operator reads it. Without a value of a row, which the error of the database can quote. */
const reasonOf = (attempt: Attempt, error: unknown): string => {
  if (attempt.failing) return failed(attempt.failing, error).message;
  return isBlocked(error) ? `other transactions blocked them: ${errorText(error)}` : errorText(error);
};

/** Runs a package again as long as somebody else blocks it, for a short time. Never throws. */
const runPackage = async (
  task: AccountsToEnd,
  accounts: readonly MissingAccount[],
  stopped: () => boolean,
): Promise<{ ended: number } | { failure: string }> => {
  for (let left = ATTEMPTS; ; left--) {
    const attempt: Attempt = {};
    try {
      return { ended: await sql.begin((tx) => endPackage(tx, task, attempt, accounts)) };
    } catch (error) {
      if (!isBlocked(error) || left <= 1 || stopped()) return { failure: reasonOf(attempt, error) };
      await Bun.sleep(PAUSE_MS);
    }
  }
};

/** One pass over the accounts of a type. Returns those that are left for the next one. */
const endAccounts = async (task: AccountsToEnd, stopped: () => boolean): Promise<MissingAccount[]> => {
  const about = { type: `${task.source.appId}.${task.source.type}` };
  const started = performance.now();
  log.info("Ending service accounts from before whose object no longer exists", { ...about, accounts: task.accounts.length });
  let ended = 0;
  let next = 0;
  const failures: { accounts: MissingAccount[]; failure: string }[] = [];
  while (next < task.accounts.length && failures.length < FAILURES_PER_PASS && !stopped()) {
    const accounts = task.accounts.slice(next, next + ACCOUNTS_PER_PACKAGE);
    next += accounts.length;
    const done = await runPackage(task, accounts, stopped);
    if ("failure" in done) failures.push({ accounts, failure: done.failure });
    else ended += done.ended;
  }
  // Those that failed come last, so they do not keep the others from ending.
  const left = [...task.accounts.slice(next), ...failures.flatMap((failed) => failed.accounts)];
  const failure = failures[0]?.failure;
  // Whoever stops the application knows why it did not finish.
  if (failure && !stopped())
    log.warn(
      `Not all service accounts from before could be ended: ${failure}. The application works all the same and tries again in ${AGAIN_AFTER_MS / 60_000} minutes`,
      { ...about, left: left.length },
    );
  log.info("Ended service accounts from before whose object no longer exists", {
    ...about,
    accounts: ended,
    left: left.length,
    seconds: Math.round((performance.now() - started) / 1000),
  });
  return left;
};

/** One pass over everything that is left. */
export const endMissingAccounts = async (stopped: () => boolean): Promise<void> => {
  for (const task of accountsToEnd.splice(0)) {
    const accounts = await endAccounts(task, stopped);
    if (accounts.length) accountsToEnd.push({ ...task, accounts });
  }
};

/**
 * Ends the accounts from before whose object is gone or in the trash, with their keys, as when an object is deleted.
 * `app.start()` calls it once the application is ready. Nothing depends on it, so a failure is only logged and tried again
 * later. The returned function stops it, and the next start goes on.
 */
export const startEndingServiceAccounts = (): (() => Promise<void>) => {
  if (!accountsToEnd.length) return async () => {};
  const job = startRuntimeInterval({
    run: async (signal) => {
      await endMissingAccounts(() => signal.aborted || backgroundWork.paused());
      // Not awaited, because it waits for this pass.
      if (!accountsToEnd.length) void job.stop();
    },
    intervalMs: AGAIN_AFTER_MS,
    onError: (error) => log.error("Service accounts from before could not be ended", { error }),
  });
  return job.stop;
};
