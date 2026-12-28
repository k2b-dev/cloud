import { sql } from "@k2b/cloud";
import type { Result } from "@k2b/stdlib";

class Refused<T> extends Error {
  constructor(readonly result: Result<T>) {
    super("The transaction was refused");
  }
}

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
