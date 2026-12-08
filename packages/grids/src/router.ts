import { type AuthContext, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import apiRoutes from "./api";
import { v2PageRoutes } from "./frontend/v2";
import { oldGridsRoutes } from "./frontend/v2/old-grids";
import { GRIDS_V2_BASE } from "./frontend/v2/paths";

/**
 * Everything Grids answers. The order matters: the addresses of the old Grids and the preview's redirects come before
 * the pages, so a six-character base ID reaches the "no longer available" page and a UUID reaches the base.
 */
export const gridsRouter = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/grids", apiRoutes)
  .route("/", oldGridsRoutes)
  .route(GRIDS_V2_BASE, v2PageRoutes);
