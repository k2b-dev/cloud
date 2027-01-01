import type { SQL } from "bun";
import { withTransaction } from "../../_internal/sql-transaction";
import type { PgError } from "../postgres";

/** Shorter than the second after which Postgres ends one of the transactions that wait for each other. */
const SHORT_WAIT = "100ms";

/**
 * Takes everything that a message can hold when the person is removed: first the chats, then the agents and the person.
 * After it nobody can begin a chat or an agent for the person.
 */
export const lockChatsAndPerson = async (tx: SQL, userId: string): Promise<void> => {
  await tx`SELECT auth.lock_chats_before_end(${userId}::uuid, NULL)`;
};

/**
 * A transaction that removes a person starts with this, before any other lock on an account. A transaction that removes
 * several people is a `transactionOverPeople()` instead.
 *
 * Usually it waits for the person first, so it comes after every other change of the account that is already there. But
 * whoever works in a chat can still need the person. So with the person in hand it waits for the chats only for a moment.
 * Then it lets go of the person and takes the chats first.
 */
export const lockPersonBeforeEnd = async (tx: SQL, userId: string): Promise<void> => {
  try {
    await withTransaction(tx, async (attempt) => {
      await attempt`SELECT 1 FROM auth.users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`;
      const [former] = await attempt<{ timeout: string }[]>`SELECT current_setting('lock_timeout') AS timeout`;
      await attempt`SELECT set_config('lock_timeout', ${SHORT_WAIT}, true)`;
      await lockChatsAndPerson(attempt, userId);
      await attempt`SELECT set_config('lock_timeout', ${former!.timeout}, true)`;
    });
  } catch (error) {
    if (((error ?? {}) as PgError).errno !== "55P03") throw error;
    await lockChatsAndPerson(tx, userId);
  }
};

/**
 * Removes a person from Cloud. Every removal goes through here, in the transaction that decided on it. Who locks an account
 * to decide calls `lockPersonBeforeEnd()` before that. Here the locks are only for those who had nothing to decide.
 *
 * It never fails because of an agent that ends at the same moment: it waits, or the end of the agent gives up.
 */
export const deletePerson = async (tx: SQL, userId: string): Promise<void> => {
  await lockChatsAndPerson(tx, userId);
  await tx`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
};
