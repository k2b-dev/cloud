/**
 * Core app — thin shell that mounts the platform API (defined in cloud-lib),
 * builds runtime pages, and runs core setup hooks. The API itself lives in
 * `@k2b/cloud/api` so other apps can import its typed client without
 * cross-app imports.
 */

import { stopLiveDictationSessions } from "@k2b/cloud/ai";
import type { AppContext } from "@k2b/cloud/server";
import { websocket } from "hono/bun";
import { createAiNotificationService } from "./ai-notifications";
import coreApi, { notificationSender } from "./api";
import { aiCapabilities } from "./capabilities";
import { app } from "./config";
import { buildSearchIndexes as buildOutgoingMailSearchIndexes } from "./migrate/core/outgoing-mail";
import { router } from "./router";
import { runCoreSetup, startCoreServices, stopCoreServices } from "./runtime-helpers";

/** Per-app Hono context: AuthContext + typed core settings snapshot. */
export type CoreAppContext = AppContext<typeof app>;

const aiNotifications = createAiNotificationService(app.notifications);

const result = await app.start({
  fetch: router.fetch,
  capabilities: aiCapabilities,
  openapi: coreApi,
  lifecycle: {
    setup: async () => {
      await runCoreSetup();
      // Searches run without the send log indexes until they are built, so startup does not wait for them.
      void buildOutgoingMailSearchIndexes();
    },
    start: async () => {
      await startCoreServices(notificationSender, aiNotifications);
    },
    stop: async () => {
      await stopLiveDictationSessions();
      await stopCoreServices(aiNotifications);
    },
  },
});

export default { ...result, websocket };
