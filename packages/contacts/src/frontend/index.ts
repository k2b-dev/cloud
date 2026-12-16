import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { ssr } from "../config";
import { contactPermissionMiddleware } from "../permissions";
import contactUpsertPage from "./[bookId]/e/[contactId]/page";
import contactCreatePage from "./[bookId]/e/page";
import bookPage from "./[bookId]/page";
import adminPage from "./admin";
import page from "./page";

export default new Hono<AuthContext>()
  .use("/", middleware.noTransform())
  .use("/:bookId", middleware.noTransform())
  .use("/:bookId/*", middleware.noTransform())
  .get("/", auth.requireRole("user", ssr.access), contactPermissionMiddleware, ...page)
  .get("/:bookId/e/:contactId", auth.requireRole("user", ssr.access), contactPermissionMiddleware, ...contactUpsertPage)
  .get("/:bookId/e", auth.requireRole("user", ssr.access), contactPermissionMiddleware, ...contactCreatePage)
  .get("/:bookId", auth.requireRole("user", ssr.access), contactPermissionMiddleware, ...bookPage);

export const adminPages = new Hono<AuthContext>()
  .use("*", middleware.noTransform())
  .get("/", auth.requireRole("admin", ssr.access), contactPermissionMiddleware, ...adminPage);
