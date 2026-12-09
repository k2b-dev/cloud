import { middleware, rateLimit } from "@k2b/cloud/server";
import { Hono } from "hono";
import { oldGridsApi } from "../frontend/v2/old-grids";
import { gridsLive } from "../service/live";
import adminSettingsRoutes from "./admin-settings";
import { gridsLiveChannels } from "./live-channels";
import v2AdminRoutes from "./v2-admin";
import v2BasesRoutes from "./v2-bases";
import v2TransfersRoutes from "./v2-transfers";
import v2TrashRoutes from "./v2-trash";

/** Where the old Grids API lived; each answers `grids_v1_removed`. */
export const OLD_API_PREFIXES = [
  "/ws",
  "/admin",
  "/templates",
  "/bases",
  "/apps",
  "/tables",
  "/fields",
  "/records",
  "/resolve",
  "/access",
  "/views",
  "/documents",
  "/evidence-exports",
  "/email-templates",
  "/formulas",
  "/html-template-fields",
  "/gql",
  "/workflows",
  "/workspace",
  "/forms",
] as const;

const oldApi = new Hono();
for (const prefix of OLD_API_PREFIXES) oldApi.all(prefix, oldGridsApi).all(`${prefix}/*`, oldGridsApi);

// The live socket owns its authentication and rate limit.
const app = new Hono()
  .use("*", middleware.noTransform())
  .route("/live", gridsLive.routes(gridsLiveChannels))
  .use(rateLimit())
  .route("/admin/settings", adminSettingsRoutes)
  .route("/admin/v2", v2AdminRoutes)
  .route("/v2/bases", v2BasesRoutes)
  .route("/v2/transfers", v2TransfersRoutes)
  .route("/v2/trash", v2TrashRoutes)
  .route("/", oldApi);

export default app;
export type ApiType = typeof app;
