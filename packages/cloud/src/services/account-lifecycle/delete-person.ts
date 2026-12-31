import type { SQL } from "bun";

/**
 * Removes a person from Cloud. Every removal goes through here, in the transaction that decided on it.
 *
 * A message locks its chat first and then needs the person and the agent, so the removal takes its locks in the same order.
 * It never fails because of an agent that ends at the same moment: it waits, or the end of the agent gives up.
 * Lock the person with `FOR NO KEY UPDATE` before this. `FOR UPDATE` would stop a message that already has its chat.
 */
export const deletePerson = async (tx: SQL, userId: string): Promise<void> => {
  await tx`SELECT auth.lock_chats_before_end(${userId}::uuid, NULL)`;
  await tx`DELETE FROM auth.users WHERE id = ${userId}::uuid`;
};
