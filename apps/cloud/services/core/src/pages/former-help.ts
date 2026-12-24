import type { AuthContext } from "@k2b/cloud/server";
import { visibleNavigationApps } from "@k2b/cloud/ssr/app-navigation";
import { getDisplayRuntimeContext, preloadDisplayApps } from "@k2b/cloud/ssr/runtime";
import type { Handler } from "hono";
import { ssr } from "../config";

/** Old bookmarks land at the application; its normal route policy controls entry. */
export const redirectFormerHelp: Handler<AuthContext> = async (c) => {
  await preloadDisplayApps(c);
  const app = getDisplayRuntimeContext(c).apps.find((entry) => entry.id === c.req.param("appId"));
  const user = c.get("user");
  const destination =
    app && (visibleNavigationApps([app], user)[0]?.nav.href || (user?.roles.includes("admin") && !app.nav ? app.adminHref : undefined));
  if (!destination || !destination.startsWith("/") || destination.startsWith("//")) return ssr.error(c, 404);
  return c.redirect(destination, 302);
};
