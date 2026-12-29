import { sql } from "@k2b/cloud";
import type { Result } from "@k2b/stdlib";

class Refused<T> extends Error {
  constructor(readonly result: Result<T>) {
    super("The transaction was refused");
  }
}

/**
 * Columns that make PostgreSQL use its indexes for the rest of the transaction. Everything that walks through a tree asks
 * for the children of one folder after the other. PostgreSQL plans that question once, from the average of all folders:
 * when the statistics know a few very full ones, it reads the whole table for each folder, also for an empty one.
 */
export const useIndexes = () => sql`set_config('enable_seqscan', 'off', true), set_config('jit', 'off', true)`;

/** One transaction that keeps nothing when it ends in a refusal. */
export const transaction = async <T>(run: (tx: typeof sql) => Promise<Result<T>>): Promise<Result<T>> => {
  try {
    return await sql.begin(async (tx) => {
      const result = await run(tx);
      if (!result.ok) throw new Refused(result);
      return result;
    });
  } catch (error) {
    if (error instanceof Refused) return error.result;
    throw error;
  }
};
