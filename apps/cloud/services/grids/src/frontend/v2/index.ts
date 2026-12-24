import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { Hono } from "hono";
import { ssr } from "../../config";
import { entryPage, homePage, settingsPage } from "./bases/page";
import { automationsPage, basePage, toAutomations } from "./code/page";
import configPage from "./config/page";
import recordPage from "./record/page";
import sqlPage from "./sql/page";
import tablePage from "./table/page";
import { basesTrashPage, expiredPage, recordsTrashPage } from "./trash/page";

/** The pages of Grids, mounted at `GRIDS_BASE` (`/app/grids`). Each screen adds one line. */
export const v2PageRoutes = new Hono<AuthContext>()
  .use("*", middleware.noTransform())
  .get("/", auth.requireRole("user", ssr.access), ...entryPage)
  .get("/papierkorb", auth.requireRole("user", ssr.access), ...basesTrashPage)
  .get("/:baseId/-/papierkorb", auth.requireRole("user", ssr.access), ...recordsTrashPage)
  .get("/:baseId/-/papierkorb/frist", auth.requireRole("user", ssr.access), ...expiredPage)
  .get("/:baseId/-/sql", auth.requireRole("user", ssr.access), ...sqlPage)
  .get("/:baseId/-/automationen", auth.requireRole("user", ssr.access), ...automationsPage)
  .get("/:baseId/-/seiten", auth.requireRole("user", ssr.access), ...basePage)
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
  .get("*", auth.requireRole("*"), (c) => ssr.error(c, 404));
