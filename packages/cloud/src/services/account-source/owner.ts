import { SQL } from "bun";
import { sql } from "../../runtime/clients";
import { SOURCE_CALL_BUDGET_MS } from ".";

/**
 * Hands a source's writes to its application, or back to Core: the only code that changes `app_owned`, which the
 * switch trigger enforces. It takes the source's exclusive lock before the row, so it waits for running writers
 * without holding the row a writer may still update, and it takes no other lock in its own transaction. Every new writer
 * of the source queues behind that wait, so it ends after a source call's lock budget: a writer that runs longer (a
 * full sync) makes the switch fail and change nothing, and the queued writers go on.
 */
export const switchSourceOwner = async (source: string, owned: boolean, db: SQL = sql): Promise<void> => {
  try {
    await db.begin(async (tx) => {
      await tx`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`;
      await tx`SELECT set_config('lock_timeout', ${`${SOURCE_CALL_BUDGET_MS}ms`}, true)`;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.source:' || ${source}, 0))`;
      const switched = await tx`UPDATE auth.sources SET app_owned = ${owned} WHERE id = ${source} RETURNING id`;
      if (!switched.length) throw new Error(`Unknown account source: ${source}`);
    });
  } catch (error) {
    if (error instanceof SQL.PostgresError && error.errno === "55P03")
      throw new Error(`Account source ${source} is still being written; its owner did not change. Retry the switch.`, { cause: error });
    throw error;
  }
};
