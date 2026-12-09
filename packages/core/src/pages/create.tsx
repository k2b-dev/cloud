import { join } from "node:path";
import { cliPluginListRoutes } from "@k2b/cloud/api";
import { type AuthContext, auth, middleware } from "@k2b/cloud/server";
import { authFlows, coreSettings, legalConsent } from "@k2b/cloud/services";
import { resolveHomePath } from "@k2b/cloud/shared";
import { getRuntimeContext, hasDedicatedRuntimeRoute } from "@k2b/cloud/ssr";
import { Hono } from "hono";
import cliInstaller from "../../../cloud-cli/scripts/install.sh" with { type: "text" };
import browserNotificationServiceWorker from "../browser-notifications/service-worker.js" with { type: "text" };
import { ssr } from "../config";
import aiAdminPage from "./admin/ai/page";
import announcementsAdminPage from "./admin/announcements/page";
import { railRedirect } from "./admin/apps/area";
import appsAccessPage from "./admin/apps/page";
import { cliPage, generalPage, legalPage, pdfPage, placesPage } from "./admin/base/page";
import codeAdminPage from "./admin/code/page";
import { groupsPage } from "./admin/groups/page";
import maintenanceAdminPage from "./admin/maintenance/page";
import {
  appsPage as outgoingMailAppsPage,
  logPage as outgoingMailLogPage,
  profilesPage as outgoingMailPage,
  templatesPage as outgoingMailTemplatesPage,
} from "./admin/outgoing-mail/page";
import { peoplePage } from "./admin/people/page";
import takeoverPage, { confirmTakeover } from "./admin/people/takeover/takeover.page";
import railAdminPage from "./admin/rail/page";
import settingsPage from "./admin/settings/page";
import {
  securityPage as adminSecurityPage,
  freeipaPage,
  linuxPage,
  operationsPage,
  registrationPage,
  signinPage,
} from "./admin/signin/page";
import sourceSwitchPage, { confirmSourceSwitch, returnSource } from "./admin/sources/confirm/confirm.page";
import { adminStart } from "./admin/start";
import storageAdminPage from "./admin/storage/page";
import pairDevicePage from "./app-approval/pair.page";
import { createAppIconRoutes } from "./app-icons";
import consentPage from "./auth/consent.page";
import { afterSignInHref, isReauthenticationRequest, resolveAuthenticatedLoginRedirect } from "./auth/login-redirect";
import newPasswordPage from "./auth/new-password/page";
import loginPage from "./auth/page";
import passwordResetPage from "./auth/password-reset/page";
import { redirectFormerHelp } from "./former-help";
import { makeLegalPage } from "./legal/page-handler";
import activityPage from "./me/activity.page";
import notificationsPage from "./me/notifications.page";
import { oldAccountAddresses } from "./me/old-addresses";
import profilePage from "./me/page";
import securityPage from "./me/security.page";
import notFoundPage from "./NotFound";
import { createResourceOpenRoutes } from "./open";

/**
 * Creates the SSR pages router.
 * App pages are served by individual containers (microservices mode).
 */
export const createPagesRouter = (options?: { brandingPublicDir?: string }): Hono<AuthContext> => {
  const brandingPublicDir = options?.brandingPublicDir ?? "public";
  const pages = new Hono<AuthContext>()
    .use("/me/notifications/history/*", middleware.noTransform())
    .use("/admin/outgoing-mail", middleware.noTransform())
    .use("/admin/outgoing-mail/*", middleware.noTransform())
    // The account activity serializes notification titles and approvals next to each other, as the pages before it.
    .use("/me/activity", middleware.noTransform())
    .use("/me/activity/*", middleware.noTransform())
    .use("/me/approvals", middleware.noTransform())
    .use("/me/approvals/*", middleware.noTransform())
    // Several settings tabs serialize text users write (feedback, conversation titles) next to other users' records.
    .use("/admin/settings/*", middleware.noTransform())
    // Sign-in & security came from those tabs: Linux identities and account operations list other people's records.
    .use("/admin/signin", middleware.noTransform())
    .use("/admin/groups", middleware.noTransform())
    .use("/admin/groups/*", middleware.noTransform())
    .use("/admin/people", middleware.noTransform())
    .use("/admin/people/*", middleware.noTransform())
    .use("/admin/signin/*", middleware.noTransform())
    .use("/admin/ai", middleware.noTransform())
    .use("/admin/ai/*", middleware.noTransform())
    .use("/admin/code", middleware.noTransform())
    // Prevent browser from caching SSR pages (user state changes on login/logout)
    // Skip for branding assets — they set their own cache headers
    .use("*", async (c, next) => {
      await next();
      if (c.req.path.startsWith("/branding/")) return;
      c.header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
      c.header("Pragma", "no-cache");
      c.header("Expires", "0");
    })
    // Root remains Core-owned while the configured app controls the landing page.
    .get("/", auth.requireRole("authenticated", ssr.access), async (c) => {
      const configured = await coreSettings.get<string>("app.home_path");
      return c.redirect(resolveHomePath(configured), 302);
    })
    .get("/help/apps/:appId", auth.requireRole("authenticated", ssr.access), redirectFormerHelp)
    .get("/help/apps/:appId/:topic", auth.requireRole("authenticated", ssr.access), redirectFormerHelp)
    // Serve the installer from the currently deployed Core bundle, rather than
    // piping a mutable branch artifact into a user's shell.
    .get("/cli", (c) => c.body(cliInstaller, 200, { "Content-Type": "text/x-shellscript; charset=utf-8" }))
    // Applications serve their own plugins under /cli/plugins/<name>/.
    .route("/cli/plugins", cliPluginListRoutes)
    .get("/service-worker.js", (c) =>
      c.body(browserNotificationServiceWorker, 200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-cache",
        "Service-Worker-Allowed": "/",
      }),
    )
    // Profile
    .get("/me", auth.requireRole("authenticated", ssr.access), auth.requireUser(ssr.access), ...profilePage)
    .get("/me/profile", (c) => c.redirect("/me", 302))
    .get("/me/security", auth.requireRole("authenticated", ssr.access), auth.requireUser(ssr.access), ...securityPage)
    .get("/me/activity", auth.requireRole("authenticated", ssr.access), auth.requireUser(ssr.access), ...activityPage)
    .get("/me/security/pair", auth.requireRole("authenticated", ssr.access), auth.requireUser(ssr.access), ...pairDevicePage)
    .get("/me/notifications", auth.requireRole("authenticated", ssr.access), auth.requireUser(ssr.access), ...notificationsPage)
    // Admin pages (admin only)
    // The administration has no start page of its own: the operations overview, or Apps without it.
    .get("/admin", auth.requireRole("admin", ssr.access), (c) => c.redirect(adminStart(getRuntimeContext(c).apps, c.req.url), 302))
    // The app bar's shortcuts became the section Navigation of Apps; the old address keeps its parameters.
    .get("/admin/rail", auth.requireRole("admin", ssr.access), (c) => c.redirect(railRedirect(c.req.url), 302))
    .get("/admin/apps/navigation", auth.requireRole("admin", ssr.access), ...railAdminPage)
    .get("/admin/announcements", auth.requireRole("admin", ssr.access), ...announcementsAdminPage)
    .get("/admin/apps", auth.requireRole("admin", ssr.access), ...appsAccessPage)
    // App credentials now live with each app under Keys › Tokens for host operation; the old address says so.
    .get("/admin/app-credentials", auth.requireRole("admin", ssr.access), (c) => c.redirect("/admin/apps?moved=credentials", 302))
    .get("/admin/outgoing-mail", auth.requireRole("admin", ssr.access), ...outgoingMailPage)
    .get("/admin/outgoing-mail/apps", auth.requireRole("admin", ssr.access), ...outgoingMailAppsPage)
    .get("/admin/outgoing-mail/log", auth.requireRole("admin", ssr.access), ...outgoingMailLogPage)
    .get("/admin/outgoing-mail/templates", auth.requireRole("admin", ssr.access), ...outgoingMailTemplatesPage)
    .get("/admin/storage", auth.requireRole("admin", ssr.access), ...storageAdminPage)
    .get("/admin/base", auth.requireRole("admin", ssr.access), ...generalPage)
    .get("/admin/base/legal", auth.requireRole("admin", ssr.access), ...legalPage)
    .get("/admin/base/pdf", auth.requireRole("admin", ssr.access), ...pdfPage)
    .get("/admin/base/places", auth.requireRole("admin", ssr.access), ...placesPage)
    .get("/admin/base/cli", auth.requireRole("admin", ssr.access), ...cliPage)
    // Managers of groups open it without the admin bar; the page refuses everyone else.
    .get("/admin/groups", auth.requireRole("user", ssr.access), ...groupsPage)
    .get("/admin/groups/:id", auth.requireRole("user", ssr.access), ...groupsPage)
    .get("/admin/people", auth.requireRole("admin", ssr.access), ...peoplePage)
    .get("/admin/people/:id", auth.requireRole("admin", ssr.access), ...peoplePage)
    // An account source's application sends an administrator here to confirm moving a Core account into the source.
    .get("/admin/people/:id/takeover", auth.requireRole("admin", ssr.access), ...takeoverPage)
    .post("/admin/people/:id/takeover", auth.requireRole("admin", ssr.access), confirmTakeover)
    // An account source application's CLI sends an administrator here to confirm a takeover of the whole source.
    .get("/admin/sources/:source/confirm", auth.requireRole("admin", ssr.access), ...sourceSwitchPage)
    .post("/admin/sources/:source/confirm", auth.requireRole("admin", ssr.access), ...confirmSourceSwitch)
    .post("/admin/sources/:source/return", auth.requireRole("admin", ssr.access), returnSource)
    .get("/admin/signin", auth.requireRole("admin", ssr.access), ...signinPage)
    .get("/admin/signin/registration", auth.requireRole("admin", ssr.access), ...registrationPage)
    .get("/admin/signin/security", auth.requireRole("admin", ssr.access), ...adminSecurityPage)
    .get("/admin/signin/linux", auth.requireRole("admin", ssr.access), ...linuxPage)
    .get("/admin/signin/freeipa", auth.requireRole("admin", ssr.access), ...freeipaPage)
    .get("/admin/signin/operations", auth.requireRole("admin", ssr.access), ...operationsPage)
    .get("/admin/settings", auth.requireRole("admin", ssr.access), ...settingsPage)
    .get("/admin/settings/maintenance", auth.requireRole("admin", ssr.access), ...maintenanceAdminPage)
    .get("/admin/ai", auth.requireRole("admin", ssr.access), ...aiAdminPage)
    .get("/admin/code", auth.requireRole("admin", ssr.access), ...codeAdminPage)
    // Keep legacy admin entry points useful when their optional UI apps are absent.
    .get("/admin/sync", auth.requireRole("admin", ssr.access), (c) => {
      const apps = getRuntimeContext(c).apps;
      return c.redirect(
        hasDedicatedRuntimeRoute(apps, "/app/accounts", "core") ? "/app/accounts#sync-activity" : "/admin/signin/freeipa",
        302,
      );
    })
    // Auth routes
    .get("/auth/continue", ...consentPage)
    .get(
      "/auth/login",
      async (c, next) => {
        if (!c.req.query("token") && (await legalConsent.pending(c))) return c.redirect(afterSignInHref(c.req.query("redirectTo")), 302);
        return next();
      },
      (c, next) =>
        isReauthenticationRequest(c.req.url)
          ? next()
          : auth.requireRole("anonymous", { onReject: (c) => resolveAuthenticatedLoginRedirect(c.req.url) })(c, next),
      ...loginPage,
    )
    .get("/auth/new-password", ...newPasswordPage)
    .get("/auth/password-reset", auth.requireRole("anonymous", auth.redirect("/")), ...passwordResetPage)
    .get("/auth/proxy-return", auth.requireRole("authenticated", ssr.access), async (c) => {
      const token = c.req.query("token");
      const target = token ? await authFlows.proxyReturn.consume({ token }) : null;
      return c.redirect(target?.url ?? "/", 302);
    })
    .get("/auth/extend", auth.requireRole("authenticated", ssr.access), async (c) => {
      return c.redirect("/me?action=extend", 302);
    })
    // Legal pages are driven by the `legal.*` settings group.
    .get("/legal/terms", auth.requireRole("*"), ...makeLegalPage("terms"))
    .get("/legal/privacy", auth.requireRole("*"), ...makeLegalPage("privacy"))
    .get("/impressum", auth.requireRole("*"), ...makeLegalPage("imprint"))
    // Branding assets (public, no auth, cached)
    .get("/branding/logo", async (c) => {
      return serveBranding(c, "app.logo", join(brandingPublicDir, "logo.svg"), "image/svg+xml");
    })
    .get("/branding/favicon", async (c) => {
      // Default favicon = same SVG as the logo. User-uploaded favicons come
      // through as data URIs and override this fallback (mime taken from the
      // data URI, so PNG/ICO uploads still work).
      return serveBranding(c, "app.favicon", join(brandingPublicDir, "logo.svg"), "image/svg+xml");
    })
    .route("/branding", createAppIconRoutes())
    .route("/open", createResourceOpenRoutes());

  // The account pages before v2: each old address leads to its new place with every parameter.
  for (const [path, redirect] of oldAccountAddresses) pages.get(path, redirect);
  // 404 catch-all (must be after all routes, the old account addresses included)
  pages.get("/*", auth.requireRole("*"), ...notFoundPage);
  return pages;
};

/** Serve a branding asset from settings (base64 data URI) or fall back to a static file. */
async function serveBranding(c: import("hono").Context, settingKey: string, fallbackPath: string, fallbackMime: string): Promise<Response> {
  const dataUri = await coreSettings.get<string>(settingKey);

  if (dataUri) {
    // Parse data URI: data:<mime>;base64,<data>
    const match = dataUri.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      const mime = match[1]!;
      const binary = Buffer.from(match[2]!, "base64");
      c.header("Content-Type", mime);
      c.header("Cache-Control", "public, max-age=3600");
      return c.body(binary);
    }
  }

  // Fallback: serve static file
  const file = Bun.file(fallbackPath);
  if (await file.exists()) {
    c.header("Content-Type", fallbackMime);
    c.header("Cache-Control", "public, max-age=3600");
    return c.body(await file.arrayBuffer());
  }

  return c.notFound();
}
