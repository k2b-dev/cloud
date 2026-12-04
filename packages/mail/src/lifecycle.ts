import type { AppLifecycle } from "@k2b/cloud/contracts";
import { requireIdentityAccessEvents } from "@k2b/cloud/events";
import { logger, startRuntimeInterval, stopRuntimeResources } from "@k2b/cloud/services";
import { stopMailDraftConnections } from "./api/draft-document-socket";
import type { createMailNotificationService } from "./notifications";
import { commandRuntime, mailRuntime } from "./service";
import { applicationAiRuntime } from "./service/application-ai-runtime";
import { startAttachmentFileBackfill, stopAttachmentFileBackfill } from "./service/attachment-file-index";
import { startConversationSummaryRuntime, stopConversationSummaryRuntime } from "./service/conversation-summary-jobs";
import { stopDraftDocumentPruning } from "./service/draft-document-log";
import { stopDraftDocumentLogPolicy } from "./service/draft-document-log-policy";
import { draftDocumentSnapshots, stopDraftDocumentSnapshots } from "./service/draft-document-snapshots";
import { stopDraftDocumentCancellation } from "./service/draft-document-socket-sql";
import { prepareDraftLeaseLocks } from "./service/draft-leases";
import { finishReplyDraftRetirements } from "./service/draft-retirement";
import { createMailRuleBrokerRetirement } from "./service/retired-rule-broker";
import { stopConversationViewCountCache } from "./service/view-count-cache";

type MailNotifications = Pick<ReturnType<typeof createMailNotificationService>, "start" | "stop">;

export const createMailLifecycle = (mailNotifications: MailNotifications): AppLifecycle => {
  let retiredRuleCleanup: ReturnType<typeof startRuntimeInterval> | undefined;

  const stopMailRuntimes = (): Promise<void> =>
    stopRuntimeResources([
      async () => {
        await retiredRuleCleanup?.stop();
        retiredRuleCleanup = undefined;
      },
      stopMailDraftConnections,
      stopDraftDocumentLogPolicy,
      stopDraftDocumentSnapshots,
      stopDraftDocumentPruning,
      stopConversationViewCountCache,
      stopAttachmentFileBackfill,
      () => stopConversationSummaryRuntime(),
      () => mailRuntime.stop(),
      applicationAiRuntime.stop,
      () => commandRuntime.stop(),
      () => mailNotifications.stop(),
      stopDraftDocumentCancellation,
    ]);

  return {
    start: async () => {
      try {
        await prepareDraftLeaseLocks();
        await requireIdentityAccessEvents();
        const retireMailRuleBroker = createMailRuleBrokerRetirement();
        retiredRuleCleanup = startRuntimeInterval({
          intervalMs: 60_000,
          run: async (signal) => {
            if (await retireMailRuleBroker(signal)) {
              const cleanup = retiredRuleCleanup;
              retiredRuleCleanup = undefined;
              void cleanup
                ?.stop()
                .catch((error) => logger("mail:retired-rules").error("Could not stop retired Mail cleanup", { error: String(error) }));
            }
          },
          onError: (error) =>
            logger("mail:retired-rules").error("Retired Mail rule broker cleanup failed; retrying", {
              error: error instanceof Error ? error.message : String(error),
            }),
        });
        await finishReplyDraftRetirements();
        await draftDocumentSnapshots.start();
        await mailNotifications.start();
        await mailRuntime.start();
        await commandRuntime.start();
        await applicationAiRuntime.start();
        await startConversationSummaryRuntime();
        startAttachmentFileBackfill();
      } catch (startError) {
        try {
          await stopMailRuntimes();
        } catch (cleanupError) {
          throw new AggregateError([startError, cleanupError], "Mail startup and cleanup failed");
        }
        throw startError;
      }
    },
    stop: stopMailRuntimes,
  };
};
