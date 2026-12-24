import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { notebooksCapabilities } from "./capabilities";
import { app, ssr } from "./config";
import pageRoutes, { adminPages as adminPageRoutes } from "./frontend";
import { notebooksLifecycle } from "./lifecycle";
import { notebooksService } from "./service";

const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/notebooks", apiRoutes)
  .route("/app/notebooks", pageRoutes)
  .route("/admin/notebooks", adminPageRoutes);

router.get("/app/notebooks/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
router.get("/admin/notebooks/*", auth.requireRole("*"), (c) => ssr.error(c, 404));

const result = await app.start({
  capabilities: notebooksCapabilities,
  fetch: router.fetch,
  openapi: apiRoutes,
  lifecycle: notebooksLifecycle,
});
export default { ...result, websocket };
export type { ApiType } from "./api";
export type {
  CreateNote,
  CreateNotebook,
  Note,
  Notebook,
  NoteTreeNode,
  NoteVersion,
  NoteWithContent,
  UpdateNote,
  UpdateNotebook,
} from "./service";
export { notebooksService as service };
