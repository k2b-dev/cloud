import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import apiRoutes from "./api";
import { adminQueueWidgetHandler } from "./api/widgets";
import { accountsCapabilities } from "./capabilities";
import { app, ssr } from "./config";
import pageRoutes from "./frontend";

const service = {};
const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/accounts", apiRoutes)
  .route("/app/accounts", pageRoutes);

router.get("/app/accounts/*", auth.requireRole("*"), (c) => ssr.error(c, 404));

export default await app.start({
  fetch: router.fetch,
  capabilities: accountsCapabilities,
  openapi: apiRoutes,
  widgets: { "admin-queue": adminQueueWidgetHandler },
});
export type { ApiType } from "./api";
export { service };
