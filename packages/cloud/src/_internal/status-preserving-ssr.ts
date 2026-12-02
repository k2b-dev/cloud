import type { HtmlFn, RenderFn } from "@k2b/ssr";
import { createSSRHandler } from "@k2b/ssr/hono";
import type { Context, Env, MiddlewareHandler, TypedResponse } from "hono";
import { setCookie } from "hono/cookie";
import type { StatusCode } from "hono/utils/http-status";
import type { PanelConsentSnapshot } from "../contracts/panel-context";
import { PWA_COOKIES, PWA_LIMITS, PWA_SCOPE } from "../contracts/pwa";
import type { RailSnapshot } from "../contracts/rail-preferences";
import type { SettingsFlat, Unflatten } from "../contracts/settings-types";
import type { User } from "../contracts/shared";
import { sessionGeneration } from "../services/session/generation";
import type { CORE_SETTINGS } from "../services/settings/core-settings";

/** The response header `@k2b/ssr/nav` compares with its generation cookie before it shows an early-fetched page. */
const NAV_GENERATION_HEADER = "Nav-Generation";

import type { CodeAdminCounts } from "../ssr/code-admin-counts";
import { preloadDisplayApps } from "../ssr/runtime";
import { readShellData, ShellDataNeeded } from "../ssr/shell-preload";
import { measureServerPhase } from "./server-timing";

type PageEnv<T extends object> = {
  Variables: {
    page: Partial<T> & { pwaAddress?: string };
    user?: User;
    railPreferences?: RailSnapshot;
    panelConsent?: PanelConsentSnapshot;
    /** Open Code-version approvals plus page reports for a Cloud admin on an admin page. */
    adminCodeApprovals?: number;
    /** The same server snapshot, reused by Administration › Code. */
    adminCodeCounts?: CodeAdminCounts;
    settings?: Unflatten<SettingsFlat<typeof CORE_SETTINGS>>;
  };
};
type SsrHandlerResult = RenderFn | Response | TypedResponse;
type SsrHandler<E extends Env, T extends object> = (context: Context<E & PageEnv<T>>) => SsrHandlerResult | Promise<SsrHandlerResult>;

/**
 * Keeps status changes made through Hono's context when the SSR adapter turns
 * a render function into a fresh Response.
 *
 * `finalizePage` runs once per rendered page after the route handler resolves
 * and before the HTML template is applied, so framework-owned page options
 * (such as the request locale for `<html lang>`) are present on every SSR
 * page without per-route plumbing. Redirects and other passthrough Responses
 * skip it.
 *
 * Rendered documents default to `Cache-Control: private, no-store` unless the
 * handler or a middleware already chose a policy.
 */
export const createStatusPreservingSsrHandler = <T extends object>(
  html: HtmlFn<T>,
  finalizePage?: (context: Context<PageEnv<T>>) => void | Promise<void>,
) => {
  const createHandler = createSSRHandler<T>(html);

  return <E extends Env = Env>(...args: [...MiddlewareHandler<E>[], SsrHandler<E, T>]) => {
    const middlewares = args.slice(0, -1) as MiddlewareHandler<E>[];
    const handler = args[args.length - 1] as SsrHandler<E, T>;

    return createHandler<E>(...middlewares, async (context) => {
      await preloadDisplayApps(context);
      const result = await measureServerPhase(context, "ssr_data", () => handler(context as Context<E & PageEnv<T>>));
      if (result instanceof Response) return result;
      await measureServerPhase(context, "ssr_finalize", () => finalizePage?.(context as unknown as Context<PageEnv<T>>));
      if (typeof result !== "function") return result;

      const status = context.newResponse(null).status;
      if (result.constructor.name === "AsyncFunction") {
        throw new Error("[ssr] ssr() render functions must be synchronous: return () => <Page />");
      }

      // The shell's data is read only for a page that shows the shell: its `Layout` stops the first render, before it
      // drew anything, to ask for it (#4889). Both renders and the read are one measured phase, one Server-Timing entry.
      const response = await measureServerPhase(context, "ssr_render", async () => {
        try {
          return await html(result, context.get("page") as T);
        } catch (error) {
          if (!(error instanceof ShellDataNeeded)) throw error;
        }
        await readShellData(context);
        return html(result, context.get("page") as T);
      });
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      const address = context.get("page").pwaAddress;
      if (address && status < 400) {
        setCookie(context, PWA_COOKIES.lastAddress, address, {
          path: PWA_SCOPE,
          secure: true,
          sameSite: "Lax",
          maxAge: PWA_LIMITS.idleDays * 86_400,
        });
      }
      const document = context.newResponse(response.body, status as StatusCode, headers);
      // A rendered document carries the signed-in user's state. Without an
      // explicit policy, a browser may show it again on Back from its HTTP
      // cache, even after sign-out. Handlers that set their own policy keep it.
      if (!document.headers.has("Cache-Control")) document.headers.set("Cache-Control", "private, no-store");
      // The session generation this page was rendered under: an early request commits only while it is still current.
      const generation = sessionGeneration(context);
      if (generation) document.headers.set(NAV_GENERATION_HEADER, generation);
      return document;
    });
  };
};
