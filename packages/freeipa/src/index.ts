import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import apiRoutes from "./api";
import { ipaSyncWidgetHandler } from "./api/widgets";
import { ipaHosts } from "./backend";
import { sourceSwitchRuntime } from "./backend/accounts/switch";
import { freeipaCapabilities } from "./capabilities";
import { app, ssr } from "./config";
import adminPageRoutes, { sharePageRoutes, userPageRoutes } from "./frontend";
import { migrate } from "./migrate";
import { ipaHostsService } from "./service";

const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/freeipa", apiRoutes)
  .route("/admin/freeipa", adminPageRoutes)
  .route("/app/freeipa", userPageRoutes)
  .route("/share/freeipa", sharePageRoutes);

router.get("/admin/freeipa/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
router.get("/app/freeipa/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
router.get("/share/freeipa/*", auth.requireRole("*"), (c) => ssr.error(c, 404, { layout: "minimal" }));
// The Hosts application became FreeIPA: its bookmarks keep working.
router.on("GET", ["/admin/ipa-hosts", "/admin/ipa-hosts/*"], (c) => {
  const url = new URL(c.req.url);
  return c.redirect(`${url.pathname.replace(/^\/admin\/ipa-hosts/, "/admin/freeipa")}${url.search}`, 301);
});

export default await app.start({
  fetch: router.fetch,
  capabilities: freeipaCapabilities,
  openapi: apiRoutes,
  widgets: { sync: ipaSyncWidgetHandler },
  lifecycle: {
    setup: async () => {
      await migrate();
    },
    start: async () => {
      await ipaHosts.sync.start();
      sourceSwitchRuntime.start();
    },
    stop: async () => {
      await sourceSwitchRuntime.stop();
      await ipaHosts.sync.stop();
    },
  },
});
export type { ApiType } from "./api";
export type { IpaHostsService } from "./service";
export { ipaHostsService as service };
