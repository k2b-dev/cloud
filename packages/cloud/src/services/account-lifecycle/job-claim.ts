import type { JobContext } from "@k2b/sync";
import { startRuntimeHeartbeat } from "../runtime-lifecycle";

/**
 * Keep the claim of a job while `run` works, however long a single step takes.
 *
 * The claim is renewed five times within `ackWaitMs`, by time and not by the
 * amount of work, until `run` has settled: also after an abort, because a
 * statement in flight still works then. A failed renewal goes to `onError` and
 * the next one follows. A run survives two failed renewals in a row: the third
 * starts at three fifths of `ackWaitMs`. When it has not succeeded at three
 * quarters either, another worker could soon take the job over, so the signal
 * given to `run` aborts. The last quarter is for the step in flight.
 */
export const withJobClaim = async <T>(
  context: Pick<JobContext<unknown>, "signal" | "heartbeat">,
  options: { ackWaitMs: number; onError(error: unknown): void },
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> => {
  const lost = new AbortController();
  const expire = () => lost.abort(new Error("The claim of this job could not be renewed in time; the run stops and is retried"));
  const watch = () => setTimeout(expire, (options.ackWaitMs * 3) / 4);
  let expiry = watch();
  let settled = false;
  const renewal = startRuntimeHeartbeat({
    intervalMs: options.ackWaitMs / 5,
    run: async () => {
      await context.heartbeat();
      if (settled) return;
      clearTimeout(expiry);
      expiry = watch();
    },
    onError: options.onError,
  });
  try {
    return await run(AbortSignal.any([context.signal, lost.signal]));
  } finally {
    settled = true;
    renewal.stop();
    clearTimeout(expiry);
  }
};
