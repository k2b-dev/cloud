import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { app, ssr } from "../../config";
import { entryPage, homePage, settingsPage } from "./bases/page";
import { automationsPage, toAutomations } from "./code/page";
import configPage from "./config/page";
import recordPage from "./record/page";
import sqlPage from "./sql/page";
import tablePage from "./table/page";
import { basesTrashPage, expiredPage, recordsTrashPage } from "./trash/page";

/**
 * The pages of Grids v2, mounted at `GRIDS_V2_BASE` (`/app/grids/v2`) before the old Grids pages. While the admin
 * switch `grids.v2_preview` is off, every address here answers 404, as if v2 did not exist. Each screen adds one line.
 */
export const v2PageRoutes = new Hono<AuthContext>()
  .use("*", middleware.noTransform())
  .use("*", async (c, next) => {
    if (!(await app.settings.get("grids.v2_preview"))) return ssr.error(c, 404);
    await next();
  })
  .get("/", auth.requireRole("user", ssr.access), ...entryPage)
  .get("/papierkorb", auth.requireRole("user", ssr.access), ...basesTrashPage)
  .get("/:baseId/-/papierkorb", auth.requireRole("user", ssr.access), ...recordsTrashPage)
  .get("/:baseId/-/papierkorb/frist", auth.requireRole("user", ssr.access), ...expiredPage)
  .get("/:baseId/-/sql", auth.requireRole("user", ssr.access), ...sqlPage)
  .get("/:baseId/-/automationen", auth.requireRole("user", ssr.access), ...automationsPage)
  // the base's Code had a settings tab and a runs page in mockup v3; it lives on its own page now
  .get("/:baseId/-/laeufe", auth.requireRole("user", ssr.access), ...toAutomations("runs"))
  .get("/:baseId/einstellungen/code", auth.requireRole("user", ssr.access), ...toAutomations())
  // a base's own addresses before its tables' (`/:baseId/:tableId`)
  .get("/:baseId/einstellungen", auth.requireRole("user", ssr.access), ...settingsPage)
  .get("/:baseId/einstellungen/:tab", auth.requireRole("user", ssr.access), ...settingsPage)
  .get("/:baseId", auth.requireRole("user", ssr.access), ...homePage)
  .get("/:baseId/:tableId/konfiguration", auth.requireRole("user", ssr.access), ...configPage)
  .get("/:baseId/:tableId/konfiguration/:tab", auth.requireRole("user", ssr.access), ...configPage)
  .get("/:baseId/:tableId", auth.requireRole("user", ssr.access), ...tablePage)
  .get("/:baseId/:tableId/:recordId", auth.requireRole("user", ssr.access), ...recordPage)
  // nothing else of v2 falls through to the old pages
  .get("*", auth.requireRole("*"), (c) => ssr.error(c, 404));
