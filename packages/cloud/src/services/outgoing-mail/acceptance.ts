import type { SQL } from "bun";
import type { MailAcceptance } from "../../contracts/outgoing-mail";
import { sql } from "../../runtime/clients";
import { withoutRequestSql } from "../../runtime/request-sql";
import { OutgoingMailError } from "./store";

/** How long a call without its own limit waits for its transaction to end after a lost COMMIT reply. */
const SETTLE_MS = 5_000;

export type MailAcceptanceCall = ReturnType<typeof startMailAcceptance>;

/**
 * One `send` or `enqueue` call up to acceptance: the caller's optional limit, and what a failure proves at this moment.
 *
 * This process alone decides whether COMMIT is sent, and it never sends one after the limit. So a call that ends before
 * COMMIT has accepted nothing and never will, even if its abandoned work is still running.
 */
export const startMailAcceptance = ({ keyed, withinMs }: { keyed: boolean; withinMs?: number }) => {
  // An earlier call with the same key may still be committing, so a keyed call proves nothing until it has looked.
  let acceptance: MailAcceptance = keyed ? "unknown" : "not_accepted";
  const deadline = withinMs === undefined ? Number.POSITIVE_INFINITY : performance.now() + withinMs;
  const limit = new AbortController();
  const expiry = Promise.withResolvers<never>();
  expiry.promise.catch(() => {});
  const timedOut = () =>
    new OutgoingMailError(
      "mail_unavailable",
      acceptance === "unknown"
        ? `Outgoing mail acceptance was still open after ${withinMs} ms. Retry with the same key.`
        : `Outgoing mail was not accepted within ${withinMs} ms.`,
    );
  const expire = () => {
    limit.abort(new Error("The limit for accepting outgoing mail has passed"));
    expiry.reject(timedOut());
  };
  const timer = withinMs === undefined ? undefined : setTimeout(expire, withinMs);
  /** Also reads the clock: a blocked event loop delays the timer, but not the limit. */
  const check = () => {
    if (!limit.signal.aborted && performance.now() >= deadline) expire();
    if (limit.signal.aborted) throw timedOut();
  };
  /** Waits for one step, no longer than the limit. */
  const within = async <T>(step: () => Promise<T>): Promise<T> => {
    if (withinMs === undefined) return step();
    check();
    return Promise.race([step(), expiry.promise]);
  };
  /**
   * Call before a statement that can wait for a lock, and before COMMIT. The server then ends the statement at the limit,
   * and refuses a COMMIT that arrives later.
   */
  const bound = async (tx: SQL) => {
    if (withinMs === undefined) return;
    check();
    const remaining = `${Math.max(1, Math.ceil(deadline - performance.now()))}ms`;
    await tx`SELECT set_config('statement_timeout', ${remaining}, true), set_config('idle_in_transaction_session_timeout', ${remaining}, true)`;
    check();
  };
  const transaction = async <T>(run: (tx: SQL) => Promise<T>): Promise<T> =>
    within(() =>
      sql.begin(async (tx) => {
        await bound(tx);
        return run(tx);
      }),
    );
  return {
    get acceptance() {
      return acceptance;
    },
    /** Aborts at the limit. */
    signal: limit.signal,
    check,
    within,
    bound,
    transaction,
    /** Call once the locks of these keys are held and no record exists for them. */
    nothingRecorded: () => {
      acceptance = "not_accepted";
    },
    /** The transaction that records the mail. Once COMMIT is on its way, only the database knows the outcome. */
    record: async <T>(run: (tx: SQL) => Promise<T>): Promise<T> =>
      transaction(async (tx) => {
        const result = await run(tx);
        await bound(tx);
        acceptance = "unknown";
        return result;
      }),
    /** After a lost COMMIT reply: waits until the transaction holding the call lock has ended, then reads what it recorded. */
    settle: async <T>(call: string, read: (tx: SQL) => Promise<T | undefined>): Promise<T | undefined> => {
      const found = await transaction(async (tx) => {
        if (withinMs === undefined) await tx`SELECT set_config('statement_timeout', ${`${SETTLE_MS}ms`}, true)`;
        await lockMailCall(tx, call);
        return read(tx);
      });
      if (!found) acceptance = "not_accepted";
      return found;
    },
    /** Best-effort cleanup and audit: it goes on after the limit, but the caller does not wait for it. */
    tidy: async (work: Promise<unknown>): Promise<void> => {
      const quiet = work.catch(() => {});
      await within(() => quiet).catch(() => {});
    },
    /** A call with a limit waits for connections on its own budget, not on that of the request it runs in. */
    run: async <T>(call: () => Promise<T>): Promise<T> => {
      try {
        return await (withinMs === undefined ? call() : withoutRequestSql(call));
      } finally {
        clearTimeout(timer);
      }
    },
  };
};

/** Held by the transaction that records one call, so `settle` can wait for its end. */
export const lockMailCall = async (tx: SQL, call: string): Promise<void> => {
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${call}, 4))`;
};
