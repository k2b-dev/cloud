import { type AuthContext, auth } from "@k2b/cloud/server";
import { Hono } from "hono";
import { ssr } from "../config";
import filesPage from "./page";

export default new Hono<AuthContext>()
  .get("/app/files", auth.requireRole("authenticated", ssr.access), ...filesPage)
  .get("/app/files/:id", auth.requireRole("authenticated", ssr.access), ...filesPage)
  .get("/app/files/*", auth.requireRole("authenticated", ssr.access), (c) => ssr.error(c, 404));
