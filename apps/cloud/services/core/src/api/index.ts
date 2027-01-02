import { aiDictationRoutes, aiSkillsRoutes } from "@k2b/cloud/ai";
import { createAiOpenAiRoutes, createCoreApiRouter } from "@k2b/cloud/api";
import { Hono } from "hono";
import { aiChatTaskExportRoutes } from "../ai-chat-task-export-routes";
import { createChatRunnerRoutes } from "../code/chat-runner";
import { app } from "../config";
import { createCoreNotificationSender } from "../notifications";
import { createAdminAppStatusRoutes } from "../pages/admin/apps/status-api";
import { createAdminAppListingRoutes } from "./admin-app-listing";
import { createAdminMaintenanceRoutes } from "./admin-maintenance";
import { managesAiPrincipalSearchTarget } from "./ai-principal-search-target";
import { createCodeActivationRoutes } from "./code-activation";
import { createCodeAdminRoutes } from "./code-admin";
import { createCodeAuthoringRoutes } from "./code-authoring";
import { createCodeOverviewRoutes } from "./code-overview";
import { createCodePageRoutes } from "./code-pages";
import { createCodeUsageRoutes } from "./code-usage";
import { terminalLogins } from "./identity-oauth-device-approval";

export const notificationSender = createCoreNotificationSender(app.notifications);
const { api } = createCoreApiRouter({
  codeChatRunner: createChatRunnerRoutes(),
  notifications: notificationSender,
  accountMails: notificationSender,
  terminalLogins,
  principalSearchTarget: managesAiPrincipalSearchTarget,
});
// Dedicated brokers must precede Task auth on /api/ai/*: the OpenAI-compatible API signs in API keys by rules of its own,
// and non-user Skills readers cannot pass the Task router's user requirement.
const coreApi = new Hono()
  .route("/code/admin", createCodeAdminRoutes())
  // Before `/code`, whose routes require a signed-in person: a page's label also answers visitors of public pages.
  .route("/code/pages", createCodePageRoutes())
  .route("/code/usage", createCodeUsageRoutes())
  .route("/code/overview", createCodeOverviewRoutes())
  .route("/code", createCodeActivationRoutes())
  .route("/code/authoring", createCodeAuthoringRoutes())
  .route("/admin/apps", createAdminAppListingRoutes())
  .route("/admin/apps", createAdminAppStatusRoutes())
  .route("/admin/maintenance", createAdminMaintenanceRoutes())
  .route("/ai/openai/v1", createAiOpenAiRoutes())
  .route("/ai/skills", aiSkillsRoutes)
  .route("/ai/dictation", aiDictationRoutes)
  .route("/ai", aiChatTaskExportRoutes)
  .route("/", api);

export default coreApi;
