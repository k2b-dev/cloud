import { logger, startRuntimeInterval } from "@k2b/cloud/services";
import { expireCodeChatDrafts } from "./chat-drafts";
import { backfillCodePages } from "./page-backfill";
import { expireCodePageReports } from "./page-reports";
import { expireCodeRuns } from "./store";

/** Core owns retention sweeps and the one-manifest-per-second upgrade sweep. Stop drains both in-flight batches. */
export const startCodeRunRetention = (): (() => Promise<void>) => {
  const pages = startRuntimeInterval({
    // At most the existing 4 MiB manifest ceiling per second, independently of history size.
    intervalMs: 1000,
    run: async (signal) => {
      await backfillCodePages(undefined, signal);
    },
    onError: (error) => {
      logger("core:code-pages").error("Code page backfill failed; the next batch will retry", {
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });
  const retention = startRuntimeInterval({
    intervalMs: 60_000,
    run: async () => {
      await expireCodeRuns({ now: new Date(), limit: 1000 });
      await expireCodeChatDrafts({ now: new Date(), limit: 1000 });
      await expireCodePageReports({ now: new Date(), limit: 1000 });
    },
    onError: (error) => {
      logger("core:code-retention").error("Code run retention failed; the next sweep will retry", {
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });
  return async () => {
    await Promise.all([pages.stop(), retention.stop()]);
  };
};
