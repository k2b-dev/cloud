import { backgroundWork, logger, startRuntimeInterval } from "@k2b/cloud/services";
import { expireCodeChatDrafts } from "./chat-drafts";
import { resumeCodeWithOwner } from "./owner-check";
import { backfillCodePages } from "./page-backfill";
import { expireCodePageReports } from "./page-reports";
import { expireCodeRuns } from "./store";

/** Drain the upgrade backlog immediately; empty passes retry at the retention cadence for rolling deployments. */
export const startCodeRunRetention = (): (() => Promise<void>) => {
  const pages = startRuntimeInterval({
    intervalMs: 60_000,
    run: async (signal) => {
      while (!backgroundWork.paused() && (await backfillCodePages(undefined, signal))) {}
    },
    onError: (error) => {
      logger("core:code-pages").error("Code page backfill failed; the next batch will retry", {
        error,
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
        error,
      });
    },
  });
  let after = "";
  const owners = startRuntimeInterval({
    intervalMs: 60_000,
    run: async (signal) => {
      after = await resumeCodeWithOwner(after, signal);
    },
    onError: (error) => {
      logger("core:code-owner").error("Looking for returned Code owners failed; the next round will retry", { error });
    },
  });
  return async () => {
    await Promise.all([pages.stop(), retention.stop(), owners.stop()]);
  };
};
