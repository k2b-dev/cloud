import { middleware, rateLimit } from "@k2b/cloud/server";
import { Hono } from "hono";
import { gridsLive } from "../service/live";
import legacyLiveRoutes from "../ws";
import accessRoutes from "./access";
import adminRoutes from "./admin";
import adminSettingsRoutes from "./admin-settings";
import baseNavigationRoutes from "./base-navigation";
import basesRoutes from "./bases";
import customAppsRoutes from "./custom-apps";
import documentsRoutes from "./documents";
import emailTemplateRoutes from "./email-templates";
import evidenceExportRoutes from "./evidence-exports";
import fieldsRoutes from "./fields";
import formsRoutes from "./forms";
import formulasRoutes from "./formulas";
import gqlRoutes from "./gql";
import htmlTemplateFieldRoutes from "./html-template-fields";
import { gridsLiveChannels } from "./live-channels";
import recordsRoutes from "./records";
import resolveRoutes from "./resolve";
import tablesRoutes from "./tables";
import templatesRoutes from "./templates";
import v2BasesRoutes from "./v2-bases";
import v2TransfersRoutes from "./v2-transfers";
import v2TrashRoutes from "./v2-trash";
import viewsRoutes from "./views";
import workflowsRoutes from "./workflows";
import workspaceRoutes from "./workspace";

// The live socket and its predecessor own their authentication and rate limit.
const app = new Hono()
  .use("*", middleware.noTransform())
  .route("/live", gridsLive.routes(gridsLiveChannels))
  .route("/ws", legacyLiveRoutes)
  .use(rateLimit())
  .route("/admin/settings", adminSettingsRoutes)
  .route("/admin", adminRoutes)
  .route("/templates", templatesRoutes)
  // Grids v2 (behind the admin switch grids.v2_preview) before the old routes.
  .route("/v2/bases", v2BasesRoutes)
  .route("/v2/transfers", v2TransfersRoutes)
  .route("/v2/trash", v2TrashRoutes)
  .route("/bases", basesRoutes)
  .route("/bases", baseNavigationRoutes)
  .route("/apps", customAppsRoutes)
  .route("/tables", tablesRoutes)
  .route("/fields", fieldsRoutes)
  .route("/records", recordsRoutes)
  .route("/resolve", resolveRoutes)
  .route("/access", accessRoutes)
  .route("/views", viewsRoutes)
  .route("/documents", documentsRoutes)
  .route("/evidence-exports", evidenceExportRoutes)
  .route("/email-templates", emailTemplateRoutes)
  .route("/formulas", formulasRoutes)
  .route("/html-template-fields", htmlTemplateFieldRoutes)
  .route("/gql", gqlRoutes)
  .route("/workflows", workflowsRoutes)
  .route("/workspace", workspaceRoutes)
  .route("/forms", formsRoutes);

export default app;
export type ApiType = typeof app;
