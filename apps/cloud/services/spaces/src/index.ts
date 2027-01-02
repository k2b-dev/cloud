import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { spacesCapabilities } from "./capabilities";
import { app, ssr } from "./config";
import pageRoutes, { adminPages as adminPageRoutes } from "./frontend";
import { backfillClaimAssignees, migrate } from "./migrate";
import { pwaRoutes } from "./pwa";
import { spacesService } from "./service";
import { itemCreateRetention } from "./service/item-create-retention";
import { takeOverSpaceAccounts } from "./service/service-accounts";

const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/spaces", apiRoutes)
  .route("/app/spaces", pageRoutes)
  .route("/admin/spaces", adminPageRoutes)
  .route("/pwa/spaces", pwaRoutes);

router.get("/app/spaces/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
router.get("/admin/spaces/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
router.get("/pwa/spaces/*", auth.requireRole("*"), (c) => ssr.error(c, 404, { layout: "pwa" }));

const result = await app.start({
  capabilities: spacesCapabilities,
  fetch: router.fetch,
  openapi: apiRoutes,
  lifecycle: {
    setup: async () => {
      await migrate();
      await takeOverSpaceAccounts(spacesCapabilities);
      await backfillClaimAssignees();
    },
    start: itemCreateRetention.start,
    stop: itemCreateRetention.stop,
  },
});
export default { ...result, websocket };
export type { ApiType } from "./api";
export { spacesService as service };
