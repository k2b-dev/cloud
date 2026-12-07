import { type AuthContext, auth } from "@k2b/cloud/server";
import { Hono } from "hono";
import { ssr } from "../config";
import { accountPage } from "./account/account.page";
import { linuxPage } from "./linux/linux.page";
import hostsPage from "./page";
import { confirmPage, requestPage } from "./requests/request.page";
import { requestsPage } from "./requests/requests.page";

export default new Hono<AuthContext>()
  .get("/", auth.requireRole("admin", ssr.access), ...hostsPage)
  .get("/requests", auth.requireRole("admin", ssr.access), ...requestsPage)
  .get("/linux-identities", auth.requireRole("admin", ssr.access), ...linuxPage);

/** The signed-in person's own FreeIPA account. */
export const userPageRoutes = new Hono<AuthContext>().get(
  "/me",
  auth.requireRole("authenticated", ssr.access),
  auth.requireUser(ssr.access),
  ...accountPage,
);

/** The request page and its email confirmation, open to everyone; the API routes behind them check who may do what. */
export const sharePageRoutes = new Hono<AuthContext>()
  .get("/request", auth.requireRole("*"), ...requestPage)
  .get("/request/confirm", auth.requireRole("*"), ...confirmPage);
