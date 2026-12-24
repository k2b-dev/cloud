/**
 * Core app — thin shell that mounts the platform API (defined in cloud-lib),
 * builds runtime pages, and runs core setup hooks. The API itself lives in
 * `@k2b/cloud/api` so other apps can import its typed client without
 * cross-app imports.
 */

import { stopLiveDictationSessions } from "@k2b/cloud/ai";
import { aiLive, aiLiveChannels } from "@k2b/cloud/ai/live";
import {
  createAppAccessRoutes,
  createAppBootstrapRoutes,
  createAppMigrationProbeRoutes,
  createMcpProtectedResourceRoutes,
  createPwaPhoneRoutes,
} from "@k2b/cloud/api";
import { type AppContext, type AuthContext, middleware } from "@k2b/cloud/server";
import { createIdentityPublicRoutes } from "@k2b/cloud/services/identity";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import { createAiNotificationService } from "./ai-notifications";
import coreApi, { notificationSender } from "./api";
import { createAnonymousGeoRoutes } from "./api/geo-anonymous";
import identityInvocationRoutes from "./api/identity-invocation";
import identityMandateRoutes from "./api/identity-mandates";
import identityOAuthDeviceApprovalRoutes from "./api/identity-oauth-device-approval";
import { createIdentityOAuthIssuanceRoutes } from "./api/identity-oauth-issuance";
import { aiCapabilities } from "./capabilities";
import { createCodeHostingRoutes } from "./code/hosting";
import { codeLiveChannels } from "./code/live";
import { createCodeBridgeRoutes, createCodeRunnerRoutes } from "./code/runner-routes";
import { app } from "./config";
import { buildSearchIndexes as buildOutgoingMailSearchIndexes } from "./migrate/core/outgoing-mail";
import { createPagesRouter } from "./pages/create";
import { runCoreSetup, startCoreServices, stopCoreServices } from "./runtime-helpers";

/** Per-app Hono context: AuthContext + typed core settings snapshot. */
export type CoreAppContext = AppContext<typeof app>;

const aiNotifications = createAiNotificationService(app.notifications);
const pages = createPagesRouter();
const mcpProtectedResource = createMcpProtectedResourceRoutes();
const identityPublicRoutes = createIdentityPublicRoutes();

const router = new Hono<AuthContext>()
  .route("/", createAppBootstrapRoutes())
  .route("/", createCodeBridgeRoutes())
  .route("/", createCodeRunnerRoutes())
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/_cloud/app-access", createAppAccessRoutes())
  .route("/", identityPublicRoutes)
  .route("/", mcpProtectedResource)
  .route("/api/ai/live", aiLive.routes({ ...aiLiveChannels, ...codeLiveChannels }))
  .route("/api/_internal/geo/v1", createAnonymousGeoRoutes())
  .route("/api/_internal/identity/v1/migration-probe", createAppMigrationProbeRoutes())
  .route("/api/_internal/identity/v1", identityInvocationRoutes)
  .route("/api/_internal/identity/v1", identityMandateRoutes)
  .route("/api/_internal/identity/v1", createIdentityOAuthIssuanceRoutes({ notifyNewAccess: notificationSender.sendOAuthNewAccess }))
  .route("/api/_internal/identity/v1", identityOAuthDeviceApprovalRoutes)
  .route("/api", coreApi)
  // The mobile app's phone-side identity endpoints; only Core receives the device key.
  .route("/pwa/_auth", createPwaPhoneRoutes({ notify: notificationSender.sendAppDevicePaired }))
  .route("/", createCodeHostingRoutes())
  .route("/", pages);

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
