import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import apiRoutes from "./api";
import { contactsCapabilities } from "./capabilities";
import { capabilityRetention } from "./capability-retention";
import { app, ssr } from "./config";
import { startDirectoryCounts } from "./directory-counts";
import pageRoutes, { adminPages as adminPageRoutes } from "./frontend";
import { migrate } from "./migrate";
import { contactsService } from "./service";
import { takeOverBookAccounts } from "./service/service-accounts";

const router = new Hono<AuthContext>()
  .use("*", middleware.runtime())
  .use("*", middleware.settings())
  .route("/api/contacts", apiRoutes)
  .route("/app/contacts", pageRoutes)
  .route("/admin/contacts", adminPageRoutes);

router.get("/app/contacts/*", auth.requireRole("*"), (c) => ssr.error(c, 404));
router.get("/admin/contacts/*", auth.requireRole("*"), (c) => ssr.error(c, 404));

let counts: ReturnType<typeof startDirectoryCounts> | undefined;
const result = await app.start({
  capabilities: contactsCapabilities,
  fetch: router.fetch,
  openapi: apiRoutes,
  lifecycle: {
    setup: async () => {
      await migrate();
      await takeOverBookAccounts(contactsCapabilities);
    },
    start: async () => {
      await capabilityRetention.start();
      counts = startDirectoryCounts();
    },
    stop: async () => {
      await Promise.all([counts?.stop(), capabilityRetention.stop()]);
      counts = undefined;
    },
  },
});
export default { ...result, websocket };
export type { ApiType } from "./api";
export type {
  Contact,
  ContactBook,
  CreateBookInput,
  CreateContactInput,
  UpdateBookInput,
  UpdateContactInput,
} from "./service";
export { contactsService as service };
