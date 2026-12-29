import { type AuthContext, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import apiRoutes from "./api";
import { app } from "./config";
import frontend from "./frontend";
import { filesLifecycle } from "./lifecycle";

const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/files", apiRoutes)
  .route("/", frontend);

export default await app.start({ fetch: router.fetch, openapi: apiRoutes, lifecycle: filesLifecycle });
export type { ApiType } from "./api";
export { storagesService as service } from "./service";
