import type { HtmlFn } from "@k2b/ssr";
import type { Context } from "hono";
import type { ClientErrorStatusCode, ServerErrorStatusCode } from "hono/utils/http-status";
import type { AppMeta } from "../contracts/app";
import { PWA_AUTH_PATH, PWA_SCOPE } from "../contracts/pwa";
import { DatabasePoolBusyError, requestSql } from "../runtime/request-sql";
import { getLocale } from "../server/locale";
import { runtime } from "../server/middleware/runtime";
import { preloadLayoutAnnouncements, settings } from "../server/middleware/settings";
import { appAccessAuthority } from "../services/app-access";
import { appAccessManagers, canRepairAppAccess } from "../services/app-access-management";
import { logger } from "../services/logging";
import { resolveAppPresentation } from "../shared/app-presentation";
import { createLoginRedirectUrl } from "../shared/redirect";
import { readThemePreferenceFromCookieHeader } from "../shared/theme";
import { preloadDisplayApps } from "../ssr/runtime";
import type { PageOptions } from "./define-app";

export type PageErrorOptions = {
  title?: string;
  description?: string;
  /** The way out; `icon` is a Tabler name without the `ti-` prefix, such as `refresh`. */
  action?: { label: string; href: string; icon?: string };
  /** Keep standalone/public pages outside the Cloud navigation shell; `pwa` renders a page of the mobile app. */
  layout?: "cloud" | "minimal" | "pwa";
};

export type PageErrorStatus = ClientErrorStatusCode | ServerErrorStatusCode;

/** Explicit document responses, bound to the owning application's SSR template. */
export const createPageResponses = <T extends PageOptions>(html: HtmlFn<T>, appId: string, requestOptions?: (c: Context) => Partial<T>) => {
  const error = async (c: Context, status: PageErrorStatus, options: PageErrorOptions = {}): Promise<Response> => {
    // Auth middleware may reject before ssr() initializes page metadata.
    c.set("page", {
      ...requestOptions?.(c),
      pwaOwner: appId,
      lang: getLocale(c),
      themePreference: readThemePreferenceFromCookieHeader(c.req.header("Cookie")),
    });
    c.header("Cache-Control", "private, no-store");
    // The overload response must render without trying the exhausted pool again.
    if (options.layout !== "pwa" && !(requestSql()?.signal.reason instanceof DatabasePoolBusyError)) await preloadLayoutAnnouncements(c);
    // Load JSX only after the application's SSR plugin has been installed.
    const { renderPageError } = await import("../ssr/PageError");
    const response = await html(renderPageError(c, status, options), c.get("page"));
    return c.newResponse(response.body, { status, headers: response.headers });
  };

  const access = {
    onReject: (c: Context, reason: "unauthenticated" | "forbidden") => {
      c.header("Cache-Control", "private, no-store");
      // Account policies can reject a resolved non-user actor as unauthenticated.
      // A browser page must not send that actor into a login/return loop.
      return reason === "unauthenticated" && !c.get("actor") ? createLoginRedirectUrl(c.req.url) : error(c, 403);
    },
  };

  /**
   * Route policy for pages of the mobile app (preview), below `/pwa/`. Only an app session reaches them. Without
   * one, Core renews the app session with the phone's device key and returns to the same page; `pwa_launch` marks
   * that return, so a second miss stops at the shell's "unavailable" state instead of bouncing again.
   */
  const pwaAccess = {
    onReject: (c: Context, reason: "unauthenticated" | "forbidden") => {
      c.header("Cache-Control", "private, no-store");
      if (reason === "forbidden" || c.get("actor")) return error(c, 403, { layout: "pwa" });
      const url = new URL(c.req.url);
      if (url.searchParams.has("pwa_launch")) return `${PWA_SCOPE}?pwa=unavailable`;
      return `${PWA_AUTH_PATH}/session/launch?to=${encodeURIComponent(url.pathname + url.search)}`;
    },
  };

  const appAccessDenied = async (c: Context, app: AppMeta): Promise<Response> => {
    await runtime()(c, async () => {});
    await settings()(c, async () => {});
    c.set("page", { lang: getLocale(c), themePreference: readThemePreferenceFromCookieHeader(c.req.header("Cookie")) });
    await preloadDisplayApps(c);
    const managers =
      app.access?.kind === "grants"
        ? await appAccessManagers(app.id).catch((error: unknown) => {
            logger("app-access").error("Could not load application access contacts", { appId: app.id, error });
            // Cloud administration remains the recovery contact when the list is unavailable.
            return [];
          })
        : [];
    const authority = appAccessAuthority(c);
    const { renderAppAccessDenied } = await import("../ssr/AppAccessDenied");
    const response = await html(
      renderAppAccessDenied(c, resolveAppPresentation(app, getLocale(c)), managers, !!authority && canRepairAppAccess(authority)),
      c.get("page"),
    );
    response.headers.set("Cache-Control", "private, no-store");
    return new Response(response.body, { status: 403, headers: response.headers });
  };
  return { access, pwaAccess, error, appAccessDenied };
};
