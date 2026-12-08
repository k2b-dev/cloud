import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { gridsCapabilities } from "./capabilities";
import { app, ssr } from "./config";
import { v2PageRoutes } from "./frontend/v2";
import { oldGridsRoutes } from "./frontend/v2/old-grids";
import { GRIDS_V2_BASE } from "./frontend/v2/paths";
import { migrate } from "./migrate";
import { gridsRuntime } from "./runtime";

const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/grids", apiRoutes)
  .route("/", oldGridsRoutes)
  .route(GRIDS_V2_BASE, v2PageRoutes);

router.get("/app/grids/*", auth.requireRole("*"), (c) => ssr.error(c, 404));

const result = await app.start({
  capabilities: gridsCapabilities,
  fetch: router.fetch,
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
