import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { gridsCapabilities } from "./capabilities";
import { app, ssr } from "./config";
import pageRoutes, { adminRoutes, customAppRoutes, publicRoutes } from "./frontend";
import { v2PageRoutes } from "./frontend/v2";
import { GRIDS_V2_BASE } from "./frontend/v2/paths";
import { gridsHelp } from "./help";
import { migrate } from "./migrate";
import { gridsRuntime } from "./runtime";
import { gridsService } from "./service";

const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/grids", apiRoutes)
  // Grids v2 before the old pages, whose `/:baseId` would take "v2" as a base
  .route(GRIDS_V2_BASE, v2PageRoutes)
  .route("/app/grids", pageRoutes)
  .route("/admin/grids", adminRoutes)
  .route("/share/grids", publicRoutes)
  .route("/apps", customAppRoutes);

router.get("/app/grids/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
router.get("/admin/grids/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
router.get("/share/grids/*", auth.requireRole("*"), (c) => ssr.error(c, 404, { layout: "minimal" }));
router.get("/apps/*", auth.requireRole("*"), (c) => ssr.error(c, 404, { layout: "minimal" }));

const result = await app.start({
  capabilities: gridsCapabilities,
  fetch: router.fetch,
  help: gridsHelp,
  openapi: apiRoutes,
  lifecycle: {
    setup: async () => {
      await migrate();
    },
    start: gridsRuntime.start,
    stop: gridsRuntime.stop,
  },
});

export default { ...result, websocket };

export type { ApiType } from "./api";
export { gridsService as service };
