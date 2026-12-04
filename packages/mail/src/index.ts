import { logger } from "@k2b/cloud/services";
import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { mailCapabilities } from "./capabilities";
import { app } from "./config";
import { createMailLifecycle } from "./lifecycle";
import {
  buildActivityFeedIndex,
  buildActorAssignmentIndex,
  buildBackfillActivityIndex,
  buildCommandTargetIndex,
  buildDraftRemoteIdIndex,
  buildFolderIdentityIndexes,
  buildMessageRepairIndexes,
  buildOpenConversationIndex,
  buildOptionalSearchIndex,
  buildProviderMessageIndex,
  buildRemoteMessageIdIndex,
  buildRuntimeHistoryIndexes,
  migrate,
} from "./migrate";
import { migrateSharedDrafts } from "./migrate-shared-drafts";
import { createMailNotificationService } from "./notifications";
import { router } from "./router";
import { startDraftDocumentLogPolicy } from "./service/draft-document-log-policy";
import { retryPendingDraftSendCloses } from "./service/draft-document-send";
import { draftDocumentSnapshots } from "./service/draft-document-snapshots";

const mailNotifications = createMailNotificationService(app.notifications);
const result = await app.start({
  capabilities: mailCapabilities,
  fetch: router.fetch,
  openapi: apiRoutes,
  lifecycle: {
    setup: async () => {
      await migrate();
      // Startup waits for none of these builds. A busy predecessor defers the rest until
      // the next start: concurrent expression builds can wait on each other's snapshots.
      void (async () => {
        await buildRuntimeHistoryIndexes();
        if ((await buildMessageRepairIndexes()) === "busy") return;
        if ((await buildBackfillActivityIndex()) === "busy") return;
        if ((await buildCommandTargetIndex()) === "busy") return;
        if ((await buildProviderMessageIndex()) === "busy") return;
        if ((await buildRemoteMessageIdIndex()) === "busy") return;
        if ((await buildDraftRemoteIdIndex()) === "busy") return;
        if ((await buildOpenConversationIndex()) === "busy") return;
        if ((await buildActivityFeedIndex()) === "busy") return;
        if ((await buildActorAssignmentIndex()) === "busy") return;
        await buildOptionalSearchIndex();
        // Last: its final rule change gives up after a short lock wait and must not defer the builds above.
        await buildFolderIdentityIndexes();
      })();
    },
    ...createMailLifecycle(mailNotifications),
  },
});
// After startup: the platform has provisioned every resource declared so far,
// so a draft log it cannot prepare leaves only shared drafts unsupported.
startDraftDocumentLogPolicy(async (signal) => {
  const log = logger("mail:startup");
  try {
    await retryPendingDraftSendCloses(signal);
    await draftDocumentSnapshots.reconcile({ signal });
  } catch (error) {
    if (!signal.aborted) log.error("Shared draft startup recovery failed; retained input awaits reconciliation", { error });
  }
  try {
    await migrateSharedDrafts(signal);
  } catch (error) {
    if (!signal.aborted) log.error("Shared draft default migration failed; progress retained for the next start", { error });
  }
});
export default { ...result, websocket };

export type { ApiType } from "./api";
export * from "./contracts";
export { mailService as service } from "./service";
