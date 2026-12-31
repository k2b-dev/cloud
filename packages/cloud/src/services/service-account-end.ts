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
  type AccountsWithoutObject,
  type Attempt,
  accountsWithoutObject,
  entryOf,
  failed,
  isBlocked,
  keyEnded,
  type MissingAccount,
  nameOf,
  objectsToday,
  takeovers,
  takeoversLike,
  typesOf,
  waitingAccounts,
  whyUnknown,
  withBelongings,
} from "./service-account-takeover";

/** Whoever changes access waits while a package deletes its accounts, so each one is short. Only an object with more is longer. */
const ACCOUNTS_PER_PACKAGE = 10;
/**
 * The shortest limit that PostgreSQL has. If anything is locked, the package gives up and starts again later. A deletion
 * also removes and changes rows of many other tables, and there is no NOWAIT for those.
 *
 * PostgreSQL ends whoever has waited for this package for a second, if the package waits for them at exactly that moment. So
 * no wait here may last. This makes it very unlikely that another person is the one who fails, but not impossible.
 */
const LOCK_WAIT_MS = 1;
/** As in the takeover, for the functions of the application. Only the objects that they found are locked then. */
const LOOKUP_IDLE_MS = 5_000;
/** From then on everybody who changes access waits for this package. Such a request waits at most five seconds. */
const DELETION_IDLE_MS = 1_000;
const ATTEMPTS = 20;
const PAUSE_MS = 500;
/** Under one old name. A pass gives up there soon if nothing works, for example because a right is missing. */
const FAILURES_PER_PASS = 3;
/**
 * From the start of one pass to the next, and before the first one. An application that says for a moment that its objects are
 * gone, for example because its table is still empty while a backup is restored, has this long to know better. Nobody can undo
 * a deletion.
 */
const PASS_EVERY_MS = 10 * 60_000;
const MINUTES = PASS_EVERY_MS / 60_000;
const WHY = "The object no longer exists";
const log = logger("service-account-end");

/**
 * All accounts with the same old name and the same old id together: an object that comes back between two packages has lost all
 * of them or none. Nobody knows here that two names or two ids mean the same object, so those can end in two packages.
 */
const packagesOf = (accounts: readonly MissingAccount[]): MissingAccount[][] => {
  const packages: MissingAccount[][] = [];
  for (const ofObject of Map.groupBy(accounts, (account) => account.object_before).values()) {
    const last = packages.at(-1);
    if (last && last.length + ofObject.length <= ACCOUNTS_PER_PACKAGE) last.push(...ofObject);
    else packages.push([...ofObject]);
  }
  return packages;
};

/**
 * Until the commit, somebody can stop the application, and this process can take over another type, which can fail. Another
 * process knows its own takeovers, so it can delete although one failed here.
 */
const requireStillAllowed = (appId: string, stopped: () => boolean): void => {
  if (stopped()) throw new Error("the application is stopping");
  const why = whyUnknown(appId);
  if (why) throw new Error(why);
};

/**
 * Deletes these accounts if their object is still missing, everything in one transaction. Returns how many it deleted.
 *
 * An object that comes back after the lookup and before the commit loses these accounts, as if it came back right after.
 *
 * It names every account by its id and never uses `resourceEnded()`: another object can have the old reference today, with
 * accounts of its own.
 */
const endPackage = async (
  tx: TransactionSQL,
  { takeover }: AccountsWithoutObject,
  attempt: Attempt,
  accounts: readonly MissingAccount[],
  stopped: () => boolean,
): Promise<number> => {
  await requireReadCommitted(tx, "The end of service accounts");
  await tx`SELECT set_config('lock_timeout', ${`${LOCK_WAIT_MS}ms`}, true),
    set_config('idle_in_transaction_session_timeout', ${`${LOOKUP_IDLE_MS}ms`}, true)`;
  // The application answers before the memberships, the access and the accounts are locked, so nobody who changes access waits
  // if it hangs here. An object that it finds stays locked until the package is over, also while the next lookup runs: whoever
  // changes this object waits. PostgreSQL ends a package without a statement, but never a slow statement.
  let missing = accounts;
  // The package can have waited for its connection. No lookup of a takeover that Cloud refused may answer either.
  requireStillAllowed(takeover.appId, stopped);
  for (const known of takeoversLike(takeover)) {
    const objects = await objectsToday(tx, known, attempt, [...new Set(missing.map((account) => account.object_before))]);
    requireStillAllowed(takeover.appId, stopped);
    missing = missing.filter((account) => objects.get(account.object_before) === null);
    if (!missing.length) return 0;
  }
  await tx`SELECT set_config('idle_in_transaction_session_timeout', ${`${DELETION_IDLE_MS}ms`}, true)`;
  // The deletion writes both tables. An open change of access holds the memberships in SHARE. It never waits for this
  // statement, because NOWAIT gives up at once, and later locks give up after LOCK_WAIT_MS. These two limits protect people.
  // That the memberships come first only makes a conflict rarer, and no test fails if somebody turns the order around.
  await tx`LOCK TABLE auth.service_account_groups, auth.access IN ROW EXCLUSIVE MODE NOWAIT`;
  const locked = await tx<AccountRow[]>`
    SELECT a.id, a.name, a.status, a.awaits_app, a.resource_id AS object_before FROM auth.service_accounts a
    WHERE ${waitingAccounts(takeover, null)} AND a.awaits_app AND (a.id, a.resource_id) IN (
      SELECT id, object FROM unnest(${toPgUuidArray(missing.map(({ id }) => id))}::uuid[],
        ${toPgTextArray(missing.map((account) => account.object_before))}::text[]) read(id, object))
    ORDER BY a.id FOR UPDATE OF a NOWAIT`;
  requireStillAllowed(takeover.appId, stopped);
  if (!locked.length) return 0;
  const ending = (await withBelongings(tx, locked)).map((account) => ({ ...account, name: nameOf(account) }));
  const ids = toPgUuidArray(ending.map(({ id }) => id));
  // The database keeps the name of a deleted account, so a title has to leave it before. Disabled, because the database
  // refuses a change of any other account at the reference of an object that has ended, and that can be another one of today.
  await tx`UPDATE auth.service_accounts a SET name = named.name, status = 'disabled'
    FROM unnest(${ids}::uuid[], ${toPgTextArray(ending.map(({ name }) => name))}::text[]) named(id, name) WHERE a.id = named.id`;
  await audit.recordMany(
    ending.flatMap((account) => [
      ...account.keys.filter((key) => key.live).map((key) => keyEnded(takeover, account, key, WHY)),
      entryOf(
        takeover,
        "service_account.delete",
        { type: "service_account", id: account.id, label: account.name },
        { serviceAccountId: account.id, why: WHY },
      ),
    ]),
    tx,
  );
  // Keys, access and memberships go with it.
  await tx`DELETE FROM auth.service_accounts WHERE id = ANY(${ids}::uuid[])`;
  // This one decides, because only the commit follows. The others before only spare people work that would be taken back.
  requireStillAllowed(takeover.appId, stopped);
  return ending.length;
};

/** Why a package failed, as an operator reads it. Without a value of a row, which the error of the database can quote. */
const textOf = (attempt: Attempt, error: unknown): string => {
  if (attempt.failing) return failed(attempt.failing, error).message;
  return isBlocked(error) ? `other transactions blocked them: ${errorText(error)}` : errorText(error);
};

/** Runs a package again as long as somebody else blocks it, for a short time. Never throws. */
const runPackage = async (
  task: AccountsWithoutObject,
  accounts: readonly MissingAccount[],
  stopped: () => boolean,
): Promise<{ ended: number } | { whyNot: string }> => {
  for (let left = ATTEMPTS; ; left--) {
    const attempt: Attempt = {};
    try {
      return { ended: await sql.begin((tx) => endPackage(tx, task, attempt, accounts, stopped)) };
    } catch (error) {
      const again = isBlocked(error) && left > 1 && !stopped();
      if (again) await Bun.sleep(PAUSE_MS);
      // Somebody can have stopped the application during the pause.
      if (!again || stopped()) return { whyNot: textOf(attempt, error) };
    }
  }
};

/** One pass over the accounts under an old name. Returns those that are left for the next one. */
const endAccounts = async (task: AccountsWithoutObject, stopped: () => boolean): Promise<MissingAccount[]> => {
  const about = { type: typesOf(task.takeover) };
  const started = performance.now();
  let ended = 0;
  let next = 0;
  const packages = packagesOf(task.accounts);
  const failures: { accounts: MissingAccount[]; whyNot: string }[] = [];
  while (next < packages.length && failures.length < FAILURES_PER_PASS && !stopped()) {
    const accounts = packages[next++]!;
    const done = await runPackage(task, accounts, stopped);
    if ("whyNot" in done) failures.push({ accounts, whyNot: done.whyNot });
    else ended += done.ended;
  }
  // Those that failed come last, so they do not keep the others from ending.
  const left = [...packages.slice(next).flat(), ...failures.flatMap((failed) => failed.accounts)];
  const whyNot = failures[0]?.whyNot;
  // Whoever stops the application knows why it did not finish.
  if (whyNot && !stopped())
    log.warn(
      `Not all service accounts from before could be ended: ${whyNot}. The application works all the same. The next pass tries again, and it can begin soon. If these accounts must stay, stop all containers of the application now`,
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

/** One pass over everything that is left. Returns what is left for the next one. */
export const endMissingAccounts = async (
  tasks: readonly AccountsWithoutObject[],
  stopped: () => boolean,
): Promise<AccountsWithoutObject[]> => {
  const left: AccountsWithoutObject[] = [];
  for (const task of tasks) {
    const accounts = await endAccounts(task, stopped);
    if (accounts.length) left.push({ ...task, accounts });
  }
  return left;
};

/**
 * Ends the accounts from before whose object is gone or in the trash, with their keys, as when an object is deleted.
 * `app.start()` calls it once the application is ready. It says at once how many there are, and the first pass comes later, so
 * an operator can still stop the application, with all its containers: each one has a time of its own, and the first one ends
 * them. Nothing depends on it, so a failure is only logged and tried again. The returned function stops it, and the next start
 * begins again. Only a test passes another time.
 */
export const startEndingServiceAccounts = (passEveryMs = PASS_EVERY_MS): (() => Promise<void>) => {
  for (const appId of new Set(takeovers.map((takeover) => takeover.appId))) {
    const why = whyUnknown(appId);
    if (why)
      log.warn(
        `Cloud cannot say which service accounts from before have lost their object, because ${why}. This container ends none of them before its next start. Another container of the application can still end them`,
        { app: appId },
      );
  }
  let left = accountsWithoutObject();
  if (!left.length) return async () => {};
  for (const task of left)
    log.warn(
      `The object of these service accounts from before no longer exists. They end with their keys in ${MINUTES} minutes if it is not back by then. Another container that was ready earlier ends them earlier. If this number cannot be right, stop all containers of the application now`,
      { type: typesOf(task.takeover), accounts: task.accounts.length },
    );
  const job = startRuntimeInterval({
    run: async (signal) => {
      left = await endMissingAccounts(left, () => signal.aborted || backgroundWork.paused());
      // Not awaited, because it waits for this pass.
      if (!left.length)
        job.stop().catch((error: unknown) => log.error("The end of service accounts from before could not be stopped", { error }));
    },
    intervalMs: passEveryMs,
    runNow: false,
    onError: (error) => log.error("Service accounts from before could not be ended", { error }),
  });
  return job.stop;
};
