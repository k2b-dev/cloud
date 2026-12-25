/** Bounded retries for the steps of an application start that need the app registry in NATS. */

import { SyncError, SyncLifecycleError } from "@k2b/sync";
import { expBackoff } from "@k2b/sync/retry";
import { JetStreamApiError } from "@nats-io/jetstream";
import { logger } from "../services/logging";

/**
 * How long all registry steps of one start may take together. A container with the supplied health check
 * turns unhealthy after 90 failed checks, 2 seconds apart, so after about 180 seconds, and `docker compose up
 * --wait` then fails. Two minutes outlast a broker that hangs for 90 seconds and leave a minute for the rest of
 * the start, so the process ends, and its restart policy applies, while Docker still reports `starting`.
 */
export const REGISTRY_STARTUP_BUDGET_MS = 120_000;

// About 2 s, doubling to 10 s, each ±50 %: applications that failed together do not ask again together.
const BACKOFF = { baseMs: 2_000, maxMs: 10_000, jitter: 0.5 };

/** The registry answered and refused this application. Asking again does not change that. */
export class RegistrationRefusedError extends Error {}

/** The start is over without a registration; `define-app` withdraws the instance and ends the process. */
export class RegistryStartupEndedError extends Error {
  constructor(
    message: string,
    readonly reason: "stopped" | "unanswered",
  ) {
    super(message);
  }
}

// `SyncLifecycleError` also bundles several timeouts of one `sync.ready()`; every other Sync error
// describes the server or the declarations, which waiting does not change. The same holds for a request that
// JetStream refuses, such as more replicas than it has servers. After a stall it can also miss a consumer (404)
// or be unavailable for a moment (503), and those pass.
const isPermanent = (error: unknown): boolean =>
  error instanceof RegistrationRefusedError ||
  (error instanceof SyncError && !(error instanceof SyncLifecycleError)) ||
  (error instanceof JetStreamApiError && (error.status === 400 || error.status === 500));

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const createRegistryStartup = ({
  appId,
  budgetMs = REGISTRY_STARTUP_BUDGET_MS,
  backoff = BACKOFF,
}: {
  appId: string;
  budgetMs?: number;
  backoff?: typeof BACKOFF;
}) => {
  const log = logger("app");
  let remainingMs = budgetMs;

  /**
   * Repeat `attempt` until it succeeds, the shared allowance is spent, or the process is told to stop. An attempt
   * never overlaps the previous one: NATS bounds each request, so every attempt settles. A refusal fails at once.
   */
  const run = async (step: string, attempt: () => Promise<void>): Promise<void> => {
    const startedAt = performance.now();
    const ended = Promise.withResolvers<never>();
    let over = false;
    let lastError: unknown;
    const stop = () => ended.reject(new RegistryStartupEndedError(`Stopping: ${appId}`, "stopped"));
    const allowance = setTimeout(() => {
      const cause = lastError === undefined ? "" : ` (last error: ${errorMessage(lastError)})`;
      ended.reject(
        new RegistryStartupEndedError(
          `App "${appId}" stops: the app registry in NATS did not answer for ${budgetMs / 1_000} seconds while it waited to ${step}${cause}`,
          "unanswered",
        ),
      );
    }, remainingMs);
    const repeat = async (): Promise<void> => {
      for (let attempts = 1; !over; attempts++) {
        try {
          await attempt();
          if (attempts > 1 && !over) log.info(`The app registry answered`, { appId, step, attempts });
          return;
        } catch (error) {
          if (isPermanent(error)) throw error;
          if (over) return;
          lastError = error;
          const retryInMs = expBackoff(attempts, backoff);
          log.warn("The app registry did not answer; trying again", {
            appId,
            step,
            attempt: attempts,
            retryInMs,
            error: errorMessage(error),
          });
          await Bun.sleep(retryInMs);
        }
      }
    };
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    try {
      await Promise.race([repeat(), ended.promise]);
    } finally {
      over = true;
      clearTimeout(allowance);
      process.off("SIGTERM", stop);
      process.off("SIGINT", stop);
      remainingMs = Math.max(0, remainingMs - (performance.now() - startedAt));
    }
  };
  return { run };
};
