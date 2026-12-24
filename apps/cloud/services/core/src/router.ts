import { aiLive, aiLiveChannels } from "@k2b/cloud/ai/live";
import {
  createAppAccessRoutes,
  createAppBootstrapRoutes,
  createAppMigrationProbeRoutes,
  createMcpProtectedResourceRoutes,
  createPwaPhoneRoutes,
} from "@k2b/cloud/api";
import { type AuthContext, middleware } from "@k2b/cloud/server";
import { createIdentityPublicRoutes } from "@k2b/cloud/services/identity";
import { Hono } from "hono";
import coreApi, { notificationSender } from "./api";
import { createAnonymousGeoRoutes } from "./api/geo-anonymous";
import identityInvocationRoutes from "./api/identity-invocation";
import identityMandateRoutes from "./api/identity-mandates";
import identityOAuthDeviceApprovalRoutes from "./api/identity-oauth-device-approval";
import { createIdentityOAuthIssuanceRoutes } from "./api/identity-oauth-issuance";
import { createCodeHostingRoutes } from "./code/hosting";
import { codeLiveChannels } from "./code/live";
import { createCodeBridgeRoutes, createCodeRunnerRoutes } from "./code/runner-routes";
import { createPagesRouter } from "./pages/create";

const pages = createPagesRouter();
const mcpProtectedResource = createMcpProtectedResourceRoutes();
const identityPublicRoutes = createIdentityPublicRoutes();

/** Every route Core answers. Kept apart from `index.ts`, which starts the app, so tests can read the real mounts. */
export const router = new Hono<AuthContext>()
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
