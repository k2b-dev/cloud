import { type AuthContext, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { app } from "./config";
import frontend from "./frontend";
import { filesLifecycle } from "./lifecycle";

const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/files", apiRoutes)
  .route("/", frontend);

const result = await app.start({ fetch: router.fetch, openapi: apiRoutes, lifecycle: filesLifecycle });
// `/api/files/live` upgrades through Bun, which needs the WebSocket handlers on the server definition.
export default { ...result, websocket };
export type { ApiType } from "./api";
export { storagesService as service } from "./service";
