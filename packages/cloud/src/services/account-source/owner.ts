import { SQL } from "bun";
import { sql } from "../../runtime/clients";
import { SOURCE_CALL_BUDGET_MS } from "./budget";

/** At most this many running operations are named; the refusal stands for all of them. */
const NAMED_OPERATIONS = 20;

/** Core still has directory operations of the source in progress; see `directoryOperation`. */
export class SourceOperationsRunning extends Error {
  constructor(
    source: string,
    readonly operations: { operation: string; key: string; expired: boolean }[],
  ) {
    super(
      `Account source ${source} has directory operations in progress; its owner did not change. Let them finish, or retry an expired one, then retry the switch.`,
    );
  }
}

/**
 * Hands a source's writes to its application, or back to Core: the only code that changes `app_owned`, which the
 * switch trigger enforces. It takes the source's exclusive lock before the row, so it waits for running writers
 * without holding the row a writer may still update, and it takes no other lock in its own transaction. Every new writer
 * of the source queues behind that wait, so it ends after a source call's lock budget: a writer that runs longer (a
 * full sync) makes the switch fail and change nothing, and the queued writers go on.
 *
 * Handing the source to its application also refuses while Core has a directory operation of the source in progress,
 * expired ones included: its claim proves it may still change the directory or commit. Waiting for it here would hold
 * the exclusive lock its commit needs, so the caller waits outside and retries. Under the exclusive lock no new claim
 * can appear.
 */
export const switchSourceOwner = async (source: string, owned: boolean, db: SQL = sql): Promise<void> => {
  try {
    await db.begin(async (tx) => {
      await tx`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;
      await tx`SELECT set_config('lock_timeout', ${`${SOURCE_CALL_BUDGET_MS}ms`}, true)`;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.source:' || ${source}, 0))`;
      if (owned) {
        const running = await tx<{ operation: string; key: string; expired: boolean }[]>`
          SELECT operation, key, expires_at < clock_timestamp() AS expired FROM auth.source_operations
          WHERE source = ${source} ORDER BY started_at, key LIMIT ${NAMED_OPERATIONS}`;
        if (running.length) throw new SourceOperationsRunning(source, running);
      }
      const switched = await tx`UPDATE auth.sources SET app_owned = ${owned} WHERE id = ${source} RETURNING id`;
      if (!switched.length) throw new Error(`Unknown account source: ${source}`);
    });
  } catch (error) {
    if (error instanceof SQL.PostgresError && error.errno === "55P03")
      throw new Error(`Account source ${source} is still being written; its owner did not change. Retry the switch.`, { cause: error });
    throw error;
  }
};
