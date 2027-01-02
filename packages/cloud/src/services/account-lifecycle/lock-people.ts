import type { SQL, TransactionSQL } from "bun";
import { sql } from "../../runtime/clients";
import type { PgError } from "../postgres";
import { lockChatsAndPerson } from "./delete-person";

/**
 * After a second of waiting, Postgres looks for transactions that wait for each other, and ends one of them. So nobody may
 * wait here for long while somebody else can wait for what this transaction has, and least of all when that second is near.
 */
const SHORT_WAIT = "100ms";
const SHORTER_WAIT = "10ms";
const SECOND_IS_NEAR_MS = 500;
/** Much more than people who write all the time need. Without an end, a sync could wait here for ever and say nothing. */
const MOST_BEGINS = 50;

/** Somebody works with what belongs to this person, and the transaction had other people already. */
class PersonBusy extends Error {
  constructor(readonly userId: string) {
    super("A person is busy");
  }
}

/** Who a transaction over many accounts removes, and who gets a new username from it. */
export type PeopleToLock = { leaving: readonly string[]; renamed: readonly string[] };
export type LockPeople = (people: PeopleToLock) => Promise<void>;

const lockForNewUsername = async (tx: SQL, userId: string): Promise<void> => {
  await tx`SELECT 1 FROM auth.users WHERE id = ${userId}::uuid FOR UPDATE`;
};

const lockAll = async (tx: TransactionSQL, { leaving, renamed }: PeopleToLock, busy: string | undefined): Promise<void> => {
  const people = [
    ...leaving.map((userId) => ({ userId, lock: lockChatsAndPerson })),
    ...renamed.map((userId) => ({ userId, lock: lockForNewUsername })),
  ].sort((one, other) => Number(other.userId === busy) - Number(one.userId === busy));
  const [first, ...others] = people;
  if (!first) return;
  await first.lock(tx, first.userId);
  const started = performance.now();
  const [former] = await tx<{ timeout: string }[]>`SELECT current_setting('lock_timeout') AS timeout`;
  for (const { userId, lock } of others) {
    const wait = performance.now() - started < SECOND_IS_NEAR_MS ? SHORT_WAIT : SHORTER_WAIT;
    await tx`SELECT set_config('lock_timeout', ${wait}, true)`;
    try {
      await lock(tx, userId);
    } catch (error) {
      if (((error ?? {}) as PgError).errno === "55P03") throw new PersonBusy(userId);
      throw error;
    }
  }
  await tx`SELECT set_config('lock_timeout', ${former!.timeout}, true)`;
};

/**
 * For a transaction that changes many accounts. It calls `lockPeople()` once, before its first lock on an account and
 * before it changes anything that a second run could not repeat. That takes every lock that a message can wait for:
 * everything of the people who leave, and the accounts that get a new username. Every other account is locked
 * `FOR NO KEY UPDATE`, and storing a message does not wait for that. Only the first agent of a person does:
 * `giveAgentForMemory()` tries for two seconds before the message has its chat, and then the message goes on without one. A
 * new username needs more, because the column has a unique index, so Postgres locks the whole account.
 *
 * A message can hold what belongs to one of these people and need another one. So this waits for somebody only while it has
 * nobody else. Whoever is busy longer than a moment makes it end the transaction, which is still empty, and begin it again
 * with that person. A savepoint is not enough: who already waits for a lock from before it can go on waiting until the whole
 * transaction ends. When it has begun too often, it gives up with an error and has changed nothing.
 */
export const transactionOverPeople = async <T>(run: (tx: TransactionSQL, lockPeople: LockPeople) => Promise<T>): Promise<T> => {
  let busy: string | undefined;
  for (let begun = 1; ; begun++) {
    try {
      return await sql.begin((tx) => run(tx, (people) => lockAll(tx, people, busy)));
    } catch (error) {
      if (!(error instanceof PersonBusy)) throw error;
      if (begun === MOST_BEGINS)
        throw new Error(
          `Somebody was busy each of the ${MOST_BEGINS} times that this change of accounts began. Nothing was changed, and it can run again.`,
        );
      busy = error.userId;
    }
  }
};
