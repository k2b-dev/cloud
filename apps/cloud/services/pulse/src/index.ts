import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import apiRoutes from "./api";
import { pulseCapabilities } from "./capabilities";
import { app, ssr } from "./config";
import pageRoutes from "./frontend";
import adminPages from "./frontend/admin/page";
import { migrate } from "./migrate";
import { pulseService } from "./service";
import { pulseRuntime } from "./service/runtime";
import { takeOverPulseAccounts } from "./service/service-accounts";

const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/pulse", apiRoutes)
  .route("/app/pulse", pageRoutes)
  .route("/admin/pulse", adminPages);

router.get("/app/pulse/*", auth.requireRole("*"), (c) => ssr.error(c, 404));

export default await app.start({
  fetch: router.fetch,
  capabilities: pulseCapabilities,
  openapi: apiRoutes,
  lifecycle: {
    setup: async () => {
      await migrate();
      await takeOverPulseAccounts(pulseCapabilities);
    },
    start: async () => {
      await pulseRuntime.start();
    },
    stop: async () => {
      await pulseRuntime.stop();
    },
  },
});

export type { ApiType } from "./api";
export { pulseService as service };
