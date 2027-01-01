import type { SQL } from "bun";

/**
 * Takes everything that a message can hold when the person is removed: first the chats, then the agents and the person.
 * A message has its chat and then needs the person, so nobody may wait for a chat with a person in hand. A transaction that
 * removes a person therefore starts with this, before any other lock on an account. After it nobody can begin a chat or an
 * agent for the person. A transaction that removes several people is a `transactionOverPeople()` instead.
 */
export const lockPersonBeforeEnd = async (tx: SQL, userId: string): Promise<void> => {
  await tx`SELECT auth.lock_chats_before_end(${userId}::uuid, NULL)`;
};

/**
 * Removes a person from Cloud. Every removal goes through here, in the transaction that decided on it. Who locks an account
 * to decide calls `lockPersonBeforeEnd()` before that. Here it is only for those who had nothing to decide.
 *
 * It never fails because of an agent that ends at the same moment: it waits, or the end of the agent gives up.
 */
export const deletePerson = async (tx: SQL, userId: string): Promise<void> => {
  await lockPersonBeforeEnd(tx, userId);
  await tx`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
};
