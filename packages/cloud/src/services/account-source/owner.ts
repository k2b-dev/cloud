import type { SQL } from "bun";
import { sql } from "../../runtime/clients";

/**
 * Hands a source's writes to its application, or back to Core: the only code that changes `app_owned`. It takes the
 * source's exclusive lock before the row, so it waits for running writers without holding the row a writer may still
 * update, and it takes no other lock in its own transaction. An UPDATE alone would lock the row first and wait in the
 * switch trigger; a writer that holds the shared lock and then updates the row would deadlock with it.
 */
export const switchSourceOwner = async (source: string, owned: boolean, db: SQL = sql): Promise<void> => {
  await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('core.auth.source:' || ${source}, 0))`;
    const switched = await tx`UPDATE auth.sources SET app_owned = ${owned} WHERE id = ${source} RETURNING id`;
    if (!switched.length) throw new Error(`Unknown account source: ${source}`);
  });
};
