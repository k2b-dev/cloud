import { type AppSkillDefinition, appSkillManifestHash, registerAppSkills, validateAppSkillCatalog } from "../ai/app-skills";
import { aiConfigRequestScope } from "../ai/config-reads";
import { createOwnedAppAccessRoutes } from "../api/app-access";
import { createAppEventDeliveryRoutes } from "../api/app-event-delivery";
import { APP_MIGRATION_TRIGGER_PATH, createAppMigrationTriggerRoutes } from "../api/app-migration-trigger";
import { createResourceAppAccessRoutes } from "../api/app-resource-access";
import { createSettingsOpsRoutes, settingsInvocationOperation } from "../api/settings-ops";
import { type AppAccessDeclaration, compileAppAccess } from "../contracts/app-access";
import { assertAssistantPlaceSkills } from "../contracts/assistant-place";
import { CAPABILITY_WIDGET_SIZE_HEADER, CapabilityInvocationBodySchema } from "../contracts/capabilities";
import { isDashboardWidgetSize } from "../contracts/widgets";
import { startAppEventDelivery } from "../events/app-event-delivery";
import { bindAppEvents } from "../events/app-events";
import { startLiveOutbox, stopLiveEngines } from "../events/live";
import { sql } from "../runtime/clients";
import { appCatalogExists, usesLegacyCatalogRenewal } from "../services/app-catalog-store";
import { applyCapabilityRevisions } from "../services/mandates/capability-revisions";
import { nextGeneration, sessionGeneration } from "../services/session/generation";
import { assertPageSwapPaths, matchPageSwapScope, registerPageSwap } from "../ssr/page-swap";
import { preloadPanelConsent } from "../ssr/panel-consent";
import { appAccessManagementPath } from "./app-access-path";
import { bindResourceAppAccess, RESOURCE_ACCESS_PATH } from "./app-access-resources";
import { createAppCapabilityRoutes } from "./app-capabilities";
import { createAppQueryRoutes } from "./app-queries";
import { registerApplicationPackage, resolveApplicationPackage } from "./application-package";
import { invokeCapabilityStream } from "./capability-streams";
import { withCapabilityRequestTimeout } from "./capability-timeout";
import { createCatalogPublication } from "./catalog-publication";
import { createCodeOwnerRoutes } from "./code-owner";
import { bindProcessApplicationId, clearProcessApplicationId } from "./process-identity";
/**
 * defineApp() — The single entry point for every cloud app.
 *
 * Merges SSR config, app meta, and server bootstrap into one call.
 * Returns `{ ssr, plugin, config, meta, start }`.
 */

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { HtmlFn, SsrConfig, SsrOptions } from "@k2b/ssr";
import { createConfig as createSsrConfig } from "@k2b/ssr";
import { routes } from "@k2b/ssr/hono";
import type { Sync } from "@k2b/sync";
import { keyboardPlatformScript } from "@k2b/ui";
import { foldScript, popupPropertiesScript } from "@k2b/ui/v2";
import { type Context, type Handler, Hono } from "hono";
import { CLOUD_CLI_PLUGIN_ROUTE } from "../cli/plugin";
import { env } from "../config/env";
import type {
  AppAdminArea,
  AppAdminNavigationGroup,
  AppAppearance,
  AppCliModules,
  AppLifecycle,
  AppMeta,
  AppPresentationCatalog,
  AppPwaPart,
  AppSearchLink,
  CloudLifecycleContext,
  WidgetEndpoint,
} from "../contracts/app";
import { PUBLIC_SURFACE_PREFIX } from "../contracts/app-domains";
import {
  CAPABILITY_FRAMEWORK_ERROR_CODES,
  CAPABILITY_MAX_REQUEST_BYTES,
  CAPABILITY_ORIGIN_HEADER,
  type CapabilityDefinitions,
  CapabilityOriginSchema,
  type CloudResourceRef,
  resolveCapabilityResourceReader,
} from "../contracts/capabilities";
import { capabilityViewLevel } from "../contracts/capability-view-level";
import { type AppInstallable, installableContains, validateInstallable } from "../contracts/installable";
import { type BoundNotificationMap, bindNotificationDefinitions, type NotificationDefinitionMap } from "../contracts/notification-types";
import { type PlatformPermission, PlatformPermissionSchema } from "../contracts/outgoing-mail";
import { isPwaPartId, PWA_AUTH_PATH, PWA_CANVAS_COLORS, PWA_MANIFEST_PATH, PWA_SHELL_APP_ID } from "../contracts/pwa";
import { rememberedPwaAddress } from "../contracts/pwa-location";
import type { AppRegistryEntry } from "../contracts/registry";
import { type CloudResourcePage, matchCloudResourcePage } from "../contracts/resource-pages";
import type { ScreenPreferences } from "../contracts/screen-preferences";
import type { AppSettingsMap, KindToType } from "../contracts/settings-types";
import type { Role } from "../contracts/shared";
import { getLocale, resolveLocale } from "../server/locale";
import { acceptAppAccessConnections, requireAppAccess, stopAppAccessConnections } from "../server/middleware/app-access";
import { type AuthContext, auth } from "../server/middleware/auth";
import { requireInvocation } from "../server/middleware/invocation";
import { sessionOriginGuard } from "../server/middleware/session-origin";
import { preloadAdminCodeApprovals } from "../ssr/admin-status";
import { openApiDocument } from "./openapi";
import { createPublicSurfaceHandler, validatePublicSurfaceRoutes } from "./public-surface";
import "../events/app-access";
import { createNestedCapabilityQuery } from "../capabilities/nested";
import { PWA_ASSET_MANIFEST_PATH } from "../contracts/pwa-assets";
import { connections } from "../runtime/connections";
import { renderRequestPoolBusy, withRequestSql } from "../runtime/request-sql";
import { DEPENDENCY_STARTUP_BUDGET_MS } from "../runtime/startup-budget";
import { matchedRouteTemplate, routeTemplate } from "../server/middleware/route-template";
import { runtime as runtimeMiddleware } from "../server/middleware/runtime";
import { preloadLayoutAnnouncements, settings as settingsMiddleware } from "../server/middleware/settings";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "../server/request-timeout";
import { setWidgetRequest } from "../server/widget-request";
import {
  capabilityInvocationOperation,
  searchInvocationOperation,
  syncInvocationOperation,
  widgetInvocationOperation,
} from "../services/identity/invocation-operations";
import { normalizeInvocationRequestId } from "../services/identity/invocation-token";
import { startLinksRuntime } from "../services/links/runtime";
import { logger } from "../services/logging";
import { errorText } from "../services/logging/database-error";
import { startMaintenanceQuiesce } from "../services/maintenance-quiesce";
import { startNotificationDefinitionRegistration } from "../services/notifications/catalog";
import { startPreviewsRuntime } from "../services/previews/runtime";
import { readRailSnapshot } from "../services/rail-snapshot";
import { screenPreferences } from "../services/screen-preferences";
import { isAppPagePath } from "../services/session";
import { get, loadCache as loadSettingsCache, set } from "../services/settings";
import { createSettingsAPI, type SettingsAPI } from "../services/settings/api";
import { registerSettings, toLegacySettingDefs } from "../services/settings/defaults";
import { createSyncOpsRoutes } from "../services/sync-ops";
import { capabilityMessages } from "../shared/capability-messages";
import { normalizeLocale } from "../shared/locale";
import { escapeHtml } from "../shared/markdown/shared";
import { type CloudThemePreference, readThemePreferenceFromCookieHeader, themeBootstrapScript } from "../shared/theme";
import { appAccentStyle, appV2InkStyle } from "../ssr/app-appearance";
import { deferShellData } from "../ssr/shell-preload";
import { validateAppAppearance } from "./app-appearance";
import { appFaviconHref } from "./app-favicon";
import { compileAppPresentation } from "./app-presentation";
import { readBoundedJson } from "./bounded-json";
import { appRuntimeMetadata, buildMetadata } from "./build-metadata";
import { compileCapabilities, invokeCompiledCapability, reviewCompiledCapability, serializeCapabilityProviderResult } from "./capabilities";
import { catalogIslandVariants } from "./catalog-variants";
import { cliPluginRoutePrefixes, createCliPluginRoutes, validateAppCliModules } from "./cli-plugins";
import { FIRST_STYLES_PATH } from "./first-styles";
import { firstStyles, firstStylesFile, firstVisitOf, loadOwnFirstStyles, loadSharedFirstStyles } from "./first-styles-catalogs";
import { FONT_FALLBACK_HEAD, fontPreloadLinks } from "./font-preloads";
import { createHeartbeat, createRegistryMembership } from "./heartbeat";
import { createHttpDrain } from "./http-drain";
import { createInstallableRoutes } from "./installable-assets";
import { installableHead, installableThemeScript } from "./installable-head";
import { createPageResponses } from "./page-responses";
import { pageScopeClass, pageStylesheetLinks, pageStylesheets, stylesheetLinks } from "./page-stylesheets";
import { getProcessSync, startProcessSync } from "./process-sync";
import { readPwaStaticAssets } from "./pwa-assets";
import { APP_READINESS_PATH, appReadinessResponse } from "./readiness";
import { appInstanceRegistry, appMembershipLock, appRegistry, type CapabilityRegistryRecord, capabilityRegistry, getApp } from "./registry";
import { createRegistryStartup, RegistryStartupEndedError } from "./registry-startup";
import { canonicalRoute, isOwnAppPath, validateAppRegistryEntry } from "./registry-validation";
import { ensureRuntimeWatcher, getCurrentRuntime, registeredCoreRelease, stopRuntimeWatcher } from "./runtime-watcher";
import { runSetupExclusively } from "./setup-lock";
import { publicFileVersion, servePublicAsset, sharedStylesheetVersion } from "./static-assets";
import { createStatusPreservingSsrHandler } from "./status-preserving-ssr";
import { WEB_VITALS_ASSET_HREF } from "./web-vitals-asset";
import { compileWidgetDeclarations } from "./widget-declarations";
import { createAppWorkloadCredential } from "./workload-credential";

/** Only development links use this start stamp to pick up rebuilds. */
const developmentStamp = Date.now();

/** Bounds the cleanup of a start that waited for the app registry in vain: long enough for what does not need NATS. */
const UNANSWERED_START_CLEANUP_MS = 3_000;

export type PageOptions = {
  title?: string;
  description?: string;
  /** Fix public displays such as Pulse, Weather and Venue monitors to one theme; otherwise follow the person's preference. */
  theme?: "light" | "dark";
  /** Framework-resolved BCP 47 document language — always the canonical request locale, never a page override. */
  lang?: string;
  /** Renders the document as a page of the installable mobile app; set by `PwaLayout`. */
  pwa?: { name: string };
  /** A successful app document may keep its same-document address changes. */
  pwaAddress?: string;
  /** The actual rendering application, including on error pages. */
  pwaOwner?: string;
};

type ResolvedPageOptions = PageOptions & {
  openResource?: CloudResourceRef;
  installable?: AppInstallable;
  performanceRoute?: string;
  themePreference?: CloudThemePreference;
  /** A browser opens this page as its document; which complete styles it holds from an earlier visit. */
  visit?: { held: string | undefined };
  appAccent?: string;
  /** Both documents carry the app's v2 inks. Only an initial v2 column needs the prepaint script. */
  appUi?: "v2" | "swap";
  /** The admin sidebar must accept another click as soon as the document appears. */
  adminLayout?: boolean;
  /**
   * `MinimalLayout ui="v2"`: the page links Core's `v2.css` in place of `global.css` (see `pageStylesheetLinks`). The
   * layout sets it only where the registered Core serves that sheet (`servedStylesheets`); the document trusts it.
   */
  stylesheets?: "v2";
  appPrimary?: AppAppearance["primary"];
  /** Signed-in pages: the person's screen preferences, for the privacy screen. */
  screen?: ScreenPreferences;
};

// ── Public types ────────────────────────────────────────────────────────────

/**
 * App definition options.
 *
 * `S` is the inferred per-app settings map (see `AppSettingsMap`). Apps that
 * declare `settings: { ... } as const` get S inferred to the literal shape;
 * `AppContext<typeof app>` then exposes the typed snapshot on `c.get("settings")`.
 *
 * Apps that omit `settings` get S = {} (no own settings — only core's are
 * available in their snapshot, populated by core's own defineApp.settings).
 */
export type AppOptions<S extends AppSettingsMap = {}, N extends NotificationDefinitionMap = {}, AppId extends string = string> = {
  id: AppId;
  /** Shared object-store package. Defaults to the app ID. */
  package?: string;
  access?: AppAccessDeclaration;
  /** Serve a separate public site on domains assigned by an administrator. */
  public?: true;
  name: string;
  icon: string;
  description: string;
  /** Optional localized overlays for app-owned presentation metadata. */
  presentation?: AppPresentationCatalog;
  appearance?: AppAppearance;
  /** URL prefix for SSR asset isolation. Omit for the global `/_ssr/` path (core). */
  basePath?: string;
  /**
   * Swap Layout content while keeping the rail, tab bar and panel document. `true` swaps within the app's route prefix.
   * A list of paths swaps only on pages under one of them, and only between pages under the same matched path; `:name`
   * stands for one path segment (`"/app/mail/:mailboxId/code"`). Default: off; focusMode pages still load a document.
   */
  pageSwap?: true | readonly string[];
  /** Base URL as seen by other containers (e.g. "http://app-notebooks:3000"). */
  baseUrl: string;
  adminHref?: string;
  /** Multi-link admin navigation contributed by this app. */
  adminNav?: ReadonlyArray<{
    section?: AppAdminArea;
    id?: string;
    label: string;
    links: ReadonlyArray<{ label: string; href: string; icon: string }>;
  }>;
  panel?: AppMeta["panel"];
  nav?: {
    href: string;
    match?: string;
    section: "primary" | "more" | "hidden";
    requiresAuth?: boolean;
    requiresRoles?: Role[];
    /**
     * Same-origin path of a `GET` route this app serves below one of its
     * `routes`. After the page loads, the shell reads it with the person's
     * session and shows the returned `AppNavBadge` count on the app's icon in
     * the rail, the phone bar, and the app grid. Protect it like any other route.
     */
    badge?: string;
  };
  /**
   * Settings owned by this app, declared as a map of dotted-key → definition.
   *
   * Example: `{ "files.filegate_url": { kind: "url", default: "" } }`.
   *
   * These keys are exposed as a typed nested snapshot on `c.get("settings")`
   * for any Hono route using `Hono<AppContext<typeof app>>`. Writes go through
   * `app.settings.set(key, value)` (also typed). The runtime registry
   * (`SETTINGS_MAP` in `services/settings/defaults.ts`) is populated from
   * this map automatically on `defineApp()` call.
   */
  settings?: S;
  /** Notification kinds owned by this app, conventionally imported from `src/notifications.ts`. */
  notifications?: N;
  /** Assistant skills owned by this app, conventionally imported from `src/skills.ts`. */
  skills?: readonly AppSkillDefinition[];
  /**
   * Legal/info links contributed by this app — aggregated app-wide via
   * `listLegalLinks()` and rendered in login footer, app Footer, rail more
   * dropdown. Each app contributes its own (e.g. core owns
   * Imprint/Privacy/Terms; applications add their own links). KISS: no `external` flag, links
   * always open in a new tab from the login footer.
   */
  legalLinks?: ReadonlyArray<{ label: string; href: string; icon?: string }>;
  /** Static destinations for the global search UI; no capabilities are created. */
  searchLinks?: readonly AppSearchLink[];
  /** One standalone App-PWA at a canonical, declared own /app/<id>/<surface>/ path. */
  installable?: AppInstallable;
  /**
   * Preview: pages of this app in the installable mobile app. Declaring it adds
   * `/pwa/<id>` to the gateway routes and lists the app in the mobile app,
   * with its name, icon and description. Serve the pages below `/pwa/<id>`
   * with `PwaLayout` and `ssr.pwaAccess`. `routes` never lists `/pwa` paths.
   */
  pwa?: {
    /** Coarse visibility in the mobile app, like `nav.requiresRoles`. Routes and services still authorize. */
    requiresRoles?: Role[];
    /**
     * Same-origin path of a `GET` route this app serves that returns an `AppNavBadge`: the count beside the part in
     * the app's sidebar, such as unread messages. Like `nav.badge`, it must be one of the app's own paths.
     */
    badge?: string;
    /**
     * Same-origin path of a `GET` route this app serves that returns a `PwaPartSummary`: one line under the part on
     * Start, such as "5 tasks for you", in the reader's locale, and its count beside the part in the sidebar when the
     * part has no `badge`. It may be the badge's route. It must be one of the app's own paths.
     */
    summary?: string;
    /**
     * Position of the part in the tab bar, sidebar and Start: parts with an order come first, ascending, so the
     * most-used parts keep their place in every language; parts without one follow, sorted by localized name. A
     * positive integer; equal orders also sort by name.
     */
    order?: number;
  };
  /**
   * Dashboard widget endpoints this app exposes. Each entry references an
   * HTTP path on this app that returns a `WidgetResponse`. The dashboard
   * reaches the declared handler through Core; the endpoint remains
   * responsible for permission gating (200 = render, 403 = unavailable at
   * the user's access level, 204 = no content).
   */
  widgets?: ReadonlyArray<WidgetEndpoint>;
  /**
   * Top-level URL prefixes the gateway should route to this app.
   *
   * Standard apps follow a four-prefix convention:
   *   `/api/<id>`     — widget, admin, ws, crud — everything HTTP API
   *   `/app/<id>`     — user-facing SSR pages
   *   `/admin/<id>`   — admin SSR pages
   *   `/public/<id>`  — built CSS and other static assets
   *
   * Apps with non-standard URLs (core's `/auth`, `/me`, `/legal/*`, `/impressum`;
   * oauth's `/oauth`, `/.well-known/...`) list whatever
   * top-level paths they own. The gateway builds a prefix trie and enforces
   * /app/<id> ownership and the reserved /pwa paths.
   */
  routes: readonly string[];
  /**
   * Narrow protocol paths authenticated by their own credential (for example
   * WOPI access_token or a signed webhook). The runtime removes web and app
   * session cookies before ANY handler on these paths, on every method.
   * This never grants access: the handler must validate its own credential.
   * Ordinary publicRoutes retain the mandatory cookie Origin guard.
   */
  sessionlessRoutes?: readonly string[];
  /** Platform services requested by this application, visible to administrators. */
  platformPermissions?: readonly PlatformPermission[];
  /**
   * Gateway-relative URL at which this app's OpenAPI 3.x JSON spec is
   * served, e.g. `"/api/notebooks/openapi.json"`. Opt-in: only set this
   * for apps whose api router is documented with `middleware.openapi()`
   * (i.e. `describeRoute()`) and worth surfacing in the api-docs aggregator.
   *
   * Pair this with `app.start({ openapi: <api router> })` — `defineApp`
   * generates the spec from that router at boot, mounts it on the
   * framework server (before the user's fetch, so it bypasses any
   * auth/rate-limit middleware), and advertises the URL via the registry
   * so `app-api-docs` picks it up automatically.
   *
   * The path must be reachable through the gateway — usually that means
   * the standard form `"/api/<id>/openapi.json"` (covered by the
   * `/api/<id>` entry in `routes`).
   */
  openapi?: string;
  /**
   * `cld` modules this app serves as plugins, keyed by module name
   * (`cld <name>`). Paths are relative to the application directory:
   *
   *   cli: { inventory: { module: "src/cli.ts", references: "src/cli-references" } }
   *
   * The production build bundles each module with its skill references into
   * the image; the framework serves them under `/cli/plugins/<name>/` to
   * authenticated callers that `cli.plugins.access` allows, and adds that
   * prefix to the app's gateway routes.
   */
  cli?: AppCliModules;
  /**
   * Project root used for SSR component IDs and development assets.
   * Defaults to `process.cwd()`. Override only if you run the entrypoint
   * from a directory other than the project root. Discovery uses APP_DIR/src
   * (or appRoot/src) plus the installed Cloud framework source.
   */
  appRoot?: string;
};

export type StartOptions = {
  /**
   * Web-standard fetch handler. Mounted at `/` of the app's container.
   * Typically you pass a Hono instance's `.fetch`:
   *
   *   const router = new Hono<AuthContext>()
   *     .use("*", middleware.runtime())
   *     .use("*", middleware.settings())
   *     .route("/api/<id>", apiRoutes)
   *     .route("/app/<id>", pageRoutes);
   *
   *   app.start({ fetch: router.fetch });
   *
   * The framework owns `/_ssr/*`, `/public/*`, and the versioned internal
   * capability and widget endpoints when their handlers are declared, and
   * registers them before this fetch — they take precedence over any
   * catch-all the app might register.
   */
  fetch: (req: Request, env?: unknown) => Response | Promise<Response>;
  /**
   * Hono router to scan for OpenAPI route metadata. When set together with
   * `defineApp({ openapi: "..." })`, the framework generates an OpenAPI
   * spec from this router and mounts it at the configured URL on the
   * framework server (before the user's fetch, so the spec stays public).
   *
   * Pass the BARE api router — the one with `describeRoute()` annotations.
   * `generateSpecs` walks the route tree without executing middleware, so
   * the inner auth/rate-limit `.use(...)` calls don't matter for spec
   * generation; they only run if the router is hit by an actual request.
   */
  openapi?: Hono<any>;
  lifecycle?: AppLifecycle;
  capabilities?: CapabilityDefinitions;
  /**
   * Handlers for declared dashboard widgets, keyed by widget id. The
   * framework exposes these only on its invocation-authenticated internal
   * route; applications may keep mounting the same handlers on their public
   * compatibility paths during the rolling migration.
   */
  widgets?: Readonly<Record<string, Handler<AuthContext>>>;
  port?: number;
  skipSetup?: boolean;
};

export type StartResult = {
  hostname: "0.0.0.0";
  port: number;
  development: boolean;
  idleTimeout: number;
  fetch: Hono["fetch"];
};

export type AppDefinition<S extends AppSettingsMap = {}, N extends NotificationDefinitionMap = {}, AppId extends string = string> = {
  // Bind the generic explicitly — without it, ssr collapses to the constraint
  // `object` and apps lose the typed `c.get("page")` (title/description/theme).
  ssr: ReturnType<typeof createStatusPreservingSsrHandler<PageOptions>> & ReturnType<typeof createPageResponses>;
  plugin: () => import("bun").BunPlugin;
  config: SsrConfig;
  meta: AppMeta;
  baseUrl: string;
  /** Normal Hono router for the public site. Adding routes requires `public: true`. */
  readonly public: Hono;
  /** Public HTML template and island assets, reusing this app's single SSR plugin/build. Call before adding page routes. */
  publicSsr: <T extends object = object>(template: NonNullable<SsrOptions<T>["template"]>) => { html: HtmlFn<T> };
  start: (opts: StartOptions) => Promise<StartResult>;
  /**
   * The process-wide @k2b/sync instance, connected and ready once `start()`
   * resolved. Reading it earlier throws: declare primitives lazily with
   * `lazySync((sync) => sync.job(...))` and use them from `lifecycle.start`
   * or request handlers.
   */
  readonly sync: Sync;
  /**
   * Phantom field — type-only carrier for the per-app settings shape. Always
   * `undefined` at runtime; do not read or assign. Used by `AppContext<App>`
   * to extract the inferred settings map via `App["_settings"]`.
   */
  readonly _settings: S;
  /**
   * Typed async settings API for this app. Keys constrained to those declared
   * in `defineApp({ settings: ... })`. Backed by Redis cache-aside (see store.ts).
   *
   * Use for read/write outside of request-scoped sync access. Inside HTTP
   * handlers, prefer `c.get("settings").x.y` (the per-request snapshot, sync,
   * frozen for the duration of the request).
   */
  readonly settings: SettingsAPI<{ [K in keyof S]: KindToType<S[K]["kind"]> }>;
  /** Typed notification descriptors declared by this app. */
  readonly notifications: BoundNotificationMap<AppId, N>;
};

// ── Implementation ──────────────────────────────────────────────────────────

const isPwaPath = (route: string): boolean => route === "/pwa" || route.startsWith("/pwa/");

/**
 * `/pwa` belongs to the mobile app shell, `/pwa/_auth` to Core, and `/pwa/<id>`
 * to the app that declares `pwa`. A part never claims a path by hand, so no app
 * can take the shell's pages or another app's part.
 */
const validateAppPwaPart = (opts: Pick<AppOptions, "id" | "routes" | "pwa">): AppPwaPart | undefined => {
  for (const route of opts.routes) {
    const path = canonicalRoute(route);
    if (!isPwaPath(path)) continue;
    if ((path === "/pwa" && opts.id === PWA_SHELL_APP_ID) || (path === PWA_AUTH_PATH && opts.id === "core")) continue;
    throw new Error(`App "${opts.id}" lists route "${route}"; /pwa is reserved for the mobile app, declare pwa: {} to get /pwa/${opts.id}`);
  }
  if (!opts.pwa) return undefined;
  if (!isPwaPartId(opts.id)) {
    throw new Error(`App "${opts.id}" cannot declare pwa; a part needs a plain id other than pwa, settings and offline`);
  }
  const { badge, summary, order } = opts.pwa;
  if (order !== undefined && !(Number.isSafeInteger(order) && order > 0)) {
    throw new Error(`App "${opts.id}" declares pwa.order ${order}; it must be a positive integer`);
  }
  for (const [field, path] of [
    ["badge", badge],
    ["summary", summary],
  ] as const) {
    if (path !== undefined && !isOwnAppPath(path, [...opts.routes, `/pwa/${opts.id}`])) {
      throw new Error(`App "${opts.id}" declares pwa.${field} "${path}"; it must be a same-origin path below one of its routes`);
    }
  }
  return {
    href: `/pwa/${opts.id}`,
    requiresRoles: opts.pwa.requiresRoles ? [...opts.pwa.requiresRoles] : undefined,
    ...(badge ? { badge } : {}),
    ...(summary ? { summary } : {}),
    ...(order !== undefined ? { order } : {}),
  };
};

/** The badge route is read by the browser through the gateway, so it must be one of this app's own paths. */
const validateAppNavBadge = (opts: Pick<AppOptions, "id" | "routes" | "nav">): void => {
  const badge = opts.nav?.badge;
  if (badge !== undefined && !isOwnAppPath(badge, opts.routes)) {
    throw new Error(`App "${opts.id}" declares nav.badge "${badge}"; it must be a same-origin path below one of its routes`);
  }
};

const validateAppPanel = (opts: Pick<AppOptions, "id" | "routes" | "basePath" | "panel">): AppMeta["panel"] => {
  const panel = opts.panel;
  if (panel === undefined) return undefined;
  if (!panel || typeof panel !== "object" || Array.isArray(panel)) throw new Error(`App "${opts.id}" declares panel; it must be an object`);
  if (typeof panel.href !== "string" || !isOwnAppPath(panel.href, opts.routes)) {
    throw new Error(`App "${opts.id}" declares panel.href "${panel.href}"; it must be a same-origin path below one of its routes`);
  }
  for (const field of ["label", "icon"] as const) {
    if (typeof panel[field] !== "string" || !panel[field].trim())
      throw new Error(`App "${opts.id}" declares panel.${field}; it must be a non-empty string`);
  }
  if (
    panel.requiresRoles !== undefined &&
    (!Array.isArray(panel.requiresRoles) || !panel.requiresRoles.every((role) => typeof role === "string"))
  ) {
    throw new Error(`App "${opts.id}" declares panel.requiresRoles; it must be an array of strings`);
  }
  if (panel.order !== undefined && !Number.isSafeInteger(panel.order)) {
    throw new Error(`App "${opts.id}" declares panel.order; it must be a safe integer`);
  }
  if (panel.code !== undefined && typeof panel.code !== "boolean")
    throw new Error(`App "${opts.id}" declares panel.code; it must be a boolean`);
  return { ...panel, requiresRoles: panel.requiresRoles ? [...panel.requiresRoles] : undefined };
};

export const defineApp = <
  const S extends AppSettingsMap = {},
  const N extends NotificationDefinitionMap = {},
  const AppId extends string = string,
>(
  opts: AppOptions<S, N, AppId>,
): AppDefinition<S, N, AppId> => {
  validatePublicSurfaceRoutes(opts.routes);
  validateAppAppearance(opts.id, opts.appearance);
  const publicRouter = new Hono();
  const appSkills = opts.skills ? validateAppSkillCatalog(opts.skills) : undefined;
  const skillsManifestHash = appSkills ? appSkillManifestHash(appSkills) : undefined;
  const isDevelopment = env.IS_DEVELOPMENT;
  const notifications = bindNotificationDefinitions(opts.id, opts.notifications);
  const cliModules = validateAppCliModules(opts.id, opts.cli);
  const pwaPart = validateAppPwaPart(opts);
  const packageName = resolveApplicationPackage(opts.id, opts.package);
  const installable = opts.installable === undefined ? undefined : validateInstallable(opts.id, opts.routes, opts.installable);
  if (installable === null)
    throw new Error(`App "${opts.id}" declares invalid installable; use a canonical own /app/<id>/<surface>/ path covered by routes`);
  let resourcePages: CloudResourcePage[] = [];
  const swapPaths = typeof opts.pageSwap === "object" ? opts.pageSwap : undefined;
  if (swapPaths) assertPageSwapPaths(swapPaths);
  const requestInstallable = (path: string) => (installable && installableContains(installable.path, path) ? installable : undefined);
  validateAppNavBadge(opts);
  const panel = validateAppPanel(opts);

  // ── 0. Register declared settings into the runtime registry ──────────
  // SETTINGS_MAP is the single source of truth for validation in store.ts
  // (writeKey checks SETTINGS_MAP.get(key)) and for snapshot.ts (allKnownKeys
  // returns SETTINGS.map(d => d.key)). Without this registration, app-declared
  // settings would be type-known but runtime-unknown.
  if (opts.settings) {
    registerSettings(toLegacySettingDefs(opts.settings as Record<string, unknown>, opts.presentation?.baseLocale ?? "en"));
  }

  // ── 1. SSR config ─────────────────────────────────────────────────────
  const rootDir = opts.appRoot ?? process.cwd();
  // The one island build of the app. Its pages and its public site (`publicSsr`) both render from it, so they read
  // the same builds the same way.
  const islandBuild = {
    dev: isDevelopment,
    verbose: true,
    rootDir,
    componentRoots: [resolve(env.APP_DIR ?? rootDir, "src"), fileURLToPath(new URL("../", import.meta.url))],
    // Every island instance already mounts inside its own error boundary; this
    // only gives the fallback Cloud's look and the reader's language.
    errorFallback: fileURLToPath(new URL("../ssr/IslandError.tsx", import.meta.url)),
    // Production islands ship only the messages of the page's `lang`.
    variants: catalogIslandVariants(),
  } satisfies SsrOptions;
  const {
    config,
    plugin,
    html: renderHtml,
  } = createSsrConfig<ResolvedPageOptions>({
    ...islandBuild,
    basePath: opts.basePath,
    template: ({
      body,
      scripts,
      title,
      description,
      theme,
      themePreference,
      visit,
      lang,
      performanceRoute,
      pwa,
      appAccent,
      appUi,
      adminLayout,
      stylesheets,
      appPrimary,
      installable: pageInstallable,
    }) => {
      // A URL changes only when what it names changes: the app's own files by their content, Core's shared sheets by
      // the release of the Core build in the registry, so every app links them under one URL per Core build.
      // All development apps revalidate Core's sheets by ETag. Per-process start times
      // would force a full download of the same sheet on every app switch.
      const sharedVersion = isDevelopment ? undefined : sharedStylesheetVersion(registeredCoreRelease());
      const appStylesheet = `/public/${opts.id}/app.css`;
      const appVersion = isDevelopment ? String(developmentStamp) : publicFileVersion(appStylesheet);
      const faviconVersion = isDevelopment
        ? developmentStamp
        : opts.id === "core"
          ? undefined
          : publicFileVersion(`/public/${opts.id}/favicon.svg`);
      const accentStyle = appUi
        ? [appAccentStyle(appAccent), appV2InkStyle(appAccent)].filter(Boolean).join(";") || undefined
        : appAccentStyle(appAccent);
      // A v2 page without the shell links Core's v2.css alone; its layout asked whether the registered Core serves it.
      // A v2 page also carries the fold that folds its heads before the first paint (`foldScript`); every other page
      // keeps its head as it was.
      const sheets = stylesheets;
      const fixed = theme !== undefined;
      const resolved = theme ?? (themePreference === "light" || themePreference === "dark" ? themePreference : undefined);
      // App pages paint the canvas before any stylesheet and give it to the
      // status bar. No status-bar style: `black-translucent` lays a blur band
      // over the top edge on iOS 26.
      const canvas = resolved ? PWA_CANVAS_COLORS[resolved] : undefined;
      // During a document cross-fade the browser sends clicks to <html> instead of the next tab or sidebar link.
      // Override global.css after the shared sheet, before the first paint.
      const instantNavigation = "<style data-cloud-app-navigation>@view-transition{navigation:none}</style>";
      const head = pageInstallable
        ? installableHead(pageInstallable, resolved)
        : pwa
          ? {
              // PwaLayout renders a MobileShell: the document says so from the first paint (see `observeMobileShell`).
              html: ` data-k2b-mobile-shell=""${canvas ? ` style="background-color:${canvas}"` : ""}`,
              viewport: "width=device-width, initial-scale=1, viewport-fit=cover",
              app: `${
                canvas
                  ? `<meta name="theme-color" content="${canvas}">`
                  : `<meta name="theme-color" media="(prefers-color-scheme: light)" content="${PWA_CANVAS_COLORS.light}">
    <meta name="theme-color" media="(prefers-color-scheme: dark)" content="${PWA_CANVAS_COLORS.dark}">
    <style data-cloud-canvas>html{background-color:${PWA_CANVAS_COLORS.light}}@media (prefers-color-scheme: dark){html{background-color:${PWA_CANVAS_COLORS.dark}}}</style>`
              }
    <link rel="manifest" href="${PWA_MANIFEST_PATH}">
    <link rel="apple-touch-icon" href="/branding/apple-touch-icon.png">
    <meta name="apple-mobile-web-app-title" content="${escapeHtml(pwa.name)}">`,
              styles: instantNavigation,
            }
          : {
              html: "",
              viewport: "width=device-width, initial-scale=1.0",
              app: `<meta name="theme-color" content="#09090b">
    <meta name="mobile-web-app-capable" content="yes">`,
              styles: adminLayout ? instantNavigation : "",
            };
      // The inline layer statement fixes the cascade order before any
      // stylesheet declares a layer. Tailwind's `properties` layer resets
      // `--tw-*` in browsers without `@property` and must stay lowest. The
      // shared stylesheet follows the app's own: an app sheet compiles without
      // Cloud's theme, so its `grid-cols-1` would otherwise cancel the shared
      // `md:grid-cols-2` (define-app.css-order.browser.test.ts).
      const page = (styles: { first: string; links: string }, scripts: string) => `<!DOCTYPE html>
<html lang="${normalizeLocale(lang)}" class="${resolved ?? "light"}"${fixed ? " data-theme-fixed" : ""}${head.html}>
  <head><meta charset="UTF-8"><meta name="viewport" content="${head.viewport}">
    <meta name="view-transition" content="same-origin">
    <title>${escapeHtml(title ?? "Cloud")}</title>
    <meta name="description" content="${escapeHtml(description ?? "Cloud workspace")}">
    ${head.app}
    <link rel="icon" href="${appFaviconHref(opts.id, faviconVersion)}">
    <style data-cloud-css-layers>@layer properties, theme, base, components, utilities;</style>${styles.first}
    ${fontPreloadLinks(body)}
    ${FONT_FALLBACK_HEAD}
    ${styles.links}${head.styles}
    <script>${themeBootstrapScript}</script><script>${keyboardPlatformScript}</script><script>${popupPropertiesScript}</script>${appUi === "v2" ? `<script>${foldScript}</script>` : ""}${pageInstallable ? `<script>${installableThemeScript(pageInstallable)}</script>` : ""}
  </head>
  <body class="k2b-ui${pageScopeClass(sheets)}${accentStyle ? " app-accent-scope" : ""}"${accentStyle ? ` style="${escapeHtml(accentStyle)}"` : ""}${appPrimary === "ai" ? ' data-k2b-primary="ai"' : ""} data-k2b-app-workspace-controller="global">
    ${body}
  </body>
  ${scripts}
  ${performanceRoute ? `<script type="module" src="${WEB_VITALS_ASSET_HREF}" data-cloud-web-vitals data-app-id="${escapeHtml(opts.id)}" data-route-template="${escapeHtml(performanceRoute)}"></script>` : ""}
</html>`;
      const sheetInput = { appStylesheet, appVersion, sharedVersion, stylesheets: sheets };
      const { fonts, rest } = pageStylesheets(sheetInput);
      const first = firstStyles({
        visit,
        release: sharedVersion,
        links: rest,
        html: () => page({ first: "", links: "" }, scripts),
        scripts,
      });
      return first
        ? page({ first: first.styles, links: stylesheetLinks([fonts]) }, first.scripts)
        : page({ first: "", links: pageStylesheetLinks(sheetInput) }, scripts);
    },
  });

  const html: HtmlFn<ResolvedPageOptions> = async (render, page) => {
    if (!page?.installable) return renderHtml(render, page);
    // Load JSX only after the standard preload/build has installed the SSR plugin.
    const { appPwaDocument } = await import("../ssr/app-pwa-document");
    return renderHtml(appPwaDocument(render, page.installable, normalizeLocale(page.lang)), page);
  };

  // Pass PageOptions explicitly so c.get("page") in apps' SSR handlers is
  // typed as Partial<PageOptions> (with title/description/theme), not the
  // bare `object` fallback the constraint would otherwise produce.
  //
  // The finalize hook resolves the request locale for `<html lang>` after all
  // route middlewares ran (so the settings snapshot is present), keeping the
  // document language request-scoped without per-page plumbing. It assigns
  // unconditionally: `<html lang>`, the Layout LocaleProvider, and
  // `getDateConfig` share one canonical `getLocale(c)` that page handlers
  // cannot override.
  const ssr = Object.assign(
    createStatusPreservingSsrHandler<ResolvedPageOptions>(html, async (c) => {
      c.get("page").installable = requestInstallable(c.req.path);
      const swapScope = swapPaths ? matchPageSwapScope(swapPaths, new URL(c.req.url).pathname) : undefined;
      if (opts.pageSwap && !c.get("page").installable && (!swapPaths || swapScope))
        registerPageSwap(c, isDevelopment ? String(developmentStamp) : `${buildMetadata.version}:${buildMetadata.release}`, swapScope);
      c.get("page").lang = getLocale(c);
      c.get("page").themePreference = readThemePreferenceFromCookieHeader(c.req.header("Cookie"));
      c.get("page").visit = firstVisitOf(c);
      const user = c.get("user");
      // A session from before the generation cookie existed gets one now, so its page swaps can compare it.
      if (user && !sessionGeneration(c)) nextGeneration(c);
      c.get("page").performanceRoute =
        user && c.get("settings")?.observability?.web_vitals?.enabled === true ? (matchedRouteTemplate(c) ?? undefined) : undefined;
      // Pages of the mobile app render in PwaLayout, which shows no announcements or rail; reading them would
      // only delay every tab switch. Core's pages below /pwa/_auth, such as its not-found page, keep the web layout.
      if (isAppPagePath(c.req.path)) {
        c.get("page").pwaOwner = opts.id;
        const url = new URL(c.req.url);
        const address = rememberedPwaAddress(url.pathname + url.search);
        if (user && address && c.newResponse(null).status < 400) c.get("page").pwaAddress = address;
        return;
      }
      if (c.get("page").installable) return;
      // Use the owning app's compiled declarations. A refused page, redirect or ambiguous
      // address cannot supply a detail. No capability call (or additional read) on render.
      if (user && resourcePages.length && c.newResponse(null).status < 300) {
        const url = new URL(c.req.raw.url);
        c.get("page").openResource = matchCloudResourcePage(url.pathname + url.search, resourcePages) ?? undefined;
      }
      // read only when the page shows the shell: `Layout` asks for it, a page without the shell reads none of it (#4889)
      deferShellData(c, () =>
        Promise.all([
          preloadLayoutAnnouncements(c),
          user ? preloadPanelConsent(c) : undefined,
          user ? readRailSnapshot(user).then((snapshot) => c.set("railPreferences", snapshot)) : undefined,
          user ? preloadAdminCodeApprovals(c) : undefined,
          // An unreadable preference keeps the page: Layout then applies the default, the privacy screen after two minutes.
          user
            ? screenPreferences.get(user.id).then(
                (screen) => (c.get("page").screen = screen),
                () => undefined,
              )
            : undefined,
        ]),
      );
    }),
    createPageResponses(html, opts.id, (c) => ({ installable: requestInstallable(c.req.path) })),
  );

  // ── 2. Meta ───────────────────────────────────────────────────────────
  const baseMeta: AppMeta = {
    package: packageName,
    id: opts.id,
    platformPermissions: opts.platformPermissions
      ? opts.platformPermissions.map((permission) => PlatformPermissionSchema.parse(permission))
      : undefined,
    name: opts.name,
    icon: opts.icon,
    description: opts.description,
    appearance: opts.appearance,
    adminHref: opts.adminHref,
    adminNav: opts.adminNav?.map(
      (group): AppAdminNavigationGroup => ({
        ...(group.section ? { section: group.section } : {}),
        id: group.id,
        label: group.label,
        links: group.links.map((link) => ({ ...link })),
      }),
    ),
    routes: [...opts.routes, ...cliPluginRoutePrefixes(cliModules), ...(pwaPart ? [pwaPart.href] : [])],
    nav: opts.nav,
    legalLinks: opts.legalLinks ? [...opts.legalLinks] : undefined,
    searchLinks: opts.searchLinks?.map((link) => ({ ...link, keywords: link.keywords ? [...link.keywords] : undefined })),
    pwa: pwaPart,
    installable: installable ?? undefined,
    panel,
    widgets: compileWidgetDeclarations(opts.id, opts.widgets),
    settingKeys: opts.settings ? Object.keys(opts.settings) : undefined,
    openapi: opts.openapi,
    cli: opts.cli,
  };
  const meta: AppMeta = {
    ...baseMeta,
    access: compileAppAccess(opts.access),
    presentation: compileAppPresentation(baseMeta, opts.presentation),
  };

  // ── 3. start() — builds and boots the Hono server ────────────────────
  const start = async (startOpts: StartOptions): Promise<StartResult> => {
    if (!opts.public && publicRouter.routes.length)
      throw new Error(`App "${opts.id}" adds app.public routes without declaring public: true`);
    const port = startOpts.port ?? 3000;
    if (env.GOTENBERG_URL)
      console.warn("[deprecation] GOTENBERG_URL only bootstraps gotenberg.url; remove it after cld admin settings status --env succeeds.");
    if (env.CLOUD_IDENTITY_JWKS_ORIGIN)
      console.warn("[deprecation] CLOUD_IDENTITY_JWKS_ORIGIN is deprecated; use CLOUD_CORE_INTERNAL_ORIGIN instead.");
    const baseUrl = opts.baseUrl;
    const log = logger("app");
    const http = createHttpDrain();
    if (!meta.access) log.warn("Application has no access declaration; legacy entry and discovery rules remain active", { appId: meta.id });

    // Settings are encrypted at rest, so every container needs the secret. It
    // is only read on the first decrypt, which meant a container without it
    // booted cleanly and failed much later with an unrelated-looking error.
    if (!connections().appSecret.current.trim()) {
      throw new Error(
        `APP_SECRET is not set (app "${meta.id}"). Settings are encrypted at rest and every app in the ` +
          "deployment must share the same value; without it the first settings read fails.",
      );
    }

    // One NATS connection and one Sync instance per process. Ready before
    // anything registers, so a discoverable app can always serve sync work.
    const dependencyStart = performance.now();
    const processSync = await startProcessSync({ application: meta.id });
    // Recovery waits share one allowance; application setup retains its lifecycle.
    const settingsStartupBudget = Math.max(0, Math.floor(DEPENDENCY_STARTUP_BUDGET_MS - (performance.now() - dependencyStart)));
    const cleanup: Array<() => void | Promise<void>> = [() => processSync.stop()];
    let shutdownPromise: Promise<void> | undefined;
    // Assigned once the server is built; a failed resume before that only runs cleanup.
    let shutdown = (): Promise<void> => stopStartedResources();
    let cleanupPromise: Promise<void> | undefined;
    const stopStartedResources = (): Promise<void> =>
      (cleanupPromise ??= (async () => {
        for (const stop of cleanup.toReversed()) {
          try {
            await stop();
          } catch (error) {
            log.error("Application cleanup failed", { appId: meta.id, error });
          }
        }
      })());
    try {
      await registerApplicationPackage(meta.id, packageName);
      bindProcessApplicationId(meta.id, meta.platformPermissions, packageName);
      cleanup.unshift(clearProcessApplicationId);
      const startedAt = Date.now();

      // OpenAPI advertised in the registry only when there's a router to
      // derive the spec from. The mount block lower down uses the same
      // flag so the registry never points at a URL that 404s.
      const advertiseOpenapi = !!(opts.openapi && startOpts.openapi);
      const compiledCapabilities = startOpts.capabilities ? compileCapabilities(meta.id, startOpts.capabilities, meta.routes) : undefined;
      if (compiledCapabilities) {
        const { manifest } = compiledCapabilities;
        resourcePages = (manifest.resourcePages ?? []).flatMap((page) => {
          const type = `${meta.id}.${page.type}`;
          return resolveCapabilityResourceReader(manifest, { type, id: "candidate" })
            ? [{ type, path: page.path, prefixes: meta.routes }]
            : [];
        });
        const requiredSkills = new Set(compiledCapabilities.manifest.types.flatMap((type) => type.assistant?.skills ?? []));
        const available = new Set(appSkills?.map((skill) => skill.name) ?? []);
        for (const name of requiredSkills) {
          if (available.has(name)) continue;
          // Published catalogs outlive deployments and do not depend on Core's asynchronous reconciliation.
          const rows = await sql`SELECT 1 FROM ai.app_skill_catalogs catalog
            WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(catalog.skills) skill WHERE skill->>'name' = ${name}) LIMIT 1`;
          if (rows.length) available.add(name);
        }
        assertAssistantPlaceSkills(compiledCapabilities.manifest, available);
      }
      if (startOpts.capabilities) bindAppEvents(meta.id, startOpts.capabilities, compiledCapabilities);
      // Registry entry
      const entry: AppRegistryEntry = {
        package: packageName,
        id: meta.id,
        ...(opts.public ? { public: true as const } : {}),
        access: meta.access,
        name: meta.name,
        icon: meta.icon,
        description: meta.description ?? "",
        presentation: meta.presentation,
        appearance: meta.appearance,
        baseUrl,
        runtime: appRuntimeMetadata,
        startedAt,
        routes: [...meta.routes],
        nav:
          meta.nav || meta.adminHref
            ? {
                href: meta.nav?.href ?? "",
                match: meta.nav?.match,
                section: meta.nav?.section ?? "hidden",
                requiresAuth: meta.nav?.requiresAuth,
                requiresRoles: meta.nav?.requiresRoles,
                badge: meta.nav?.badge,
                adminHref: meta.adminHref,
              }
            : undefined,
        adminNav: meta.adminNav?.map((group) => ({
          ...(group.section ? { section: group.section } : {}),
          id: group.id,
          label: group.label,
          links: group.links.map((link) => ({ ...link })),
        })),
        capabilities: compiledCapabilities
          ? {
              protocolVersion: compiledCapabilities.manifest.protocolVersion,
              manifestHash: compiledCapabilities.manifest.manifestHash,
            }
          : undefined,
        skills: skillsManifestHash ? { manifestHash: skillsManifestHash } : undefined,
        legalLinks: meta.legalLinks ? meta.legalLinks.map((l) => ({ ...l })) : undefined,
        searchLinks: meta.searchLinks,
        pwa: meta.pwa
          ? {
              href: meta.pwa.href,
              requiresRoles: meta.pwa.requiresRoles ? [...meta.pwa.requiresRoles] : undefined,
              ...(meta.pwa.badge ? { badge: meta.pwa.badge } : {}),
              ...(meta.pwa.summary ? { summary: meta.pwa.summary } : {}),
              ...(meta.pwa.order !== undefined ? { order: meta.pwa.order } : {}),
            }
          : undefined,
        installable: meta.installable,
        panel: meta.panel
          ? { ...meta.panel, requiresRoles: meta.panel.requiresRoles ? [...meta.panel.requiresRoles] : undefined }
          : undefined,
        widgets: meta.widgets?.map((widget) => ({
          ...widget,
          ...(widget.settings ? { settings: structuredClone(widget.settings) } : {}),
          sizes: widget.sizes ? [...widget.sizes] : undefined,
          requiresRoles: widget.requiresRoles ? [...widget.requiresRoles] : undefined,
        })),
        platformPermissions: meta.platformPermissions ? [...meta.platformPermissions] : undefined,
        settingKeys: meta.settingKeys ? [...meta.settingKeys] : undefined,
        openapi: advertiseOpenapi ? opts.openapi : undefined,
        cliModules: cliModules.length > 0 ? cliModules : undefined,
      };

      const registryError = validateAppRegistryEntry(entry);
      if (registryError) throw new Error(`Invalid app registry entry: ${registryError}`);

      // Both shared entries follow one process membership; creating it touches no Sync resources.
      const membership = createRegistryMembership(meta.id, {
        registry: appInstanceRegistry,
        lock: appMembershipLock,
        startedAt: entry.startedAt,
        bootstrap: connections().bootstrap,
      });
      // Every registry step of this start shares one allowance.
      const registryStartup = createRegistryStartup({ appId: meta.id });
      const publishCatalog = createCatalogPublication();
      const publishSkills = async (options?: Parameters<typeof publishCatalog>[2]): Promise<void> => {
        if (appSkills && skillsManifestHash)
          await publishCatalog(skillsManifestHash, () => registerAppSkills(meta.id, appSkills, skillsManifestHash), options);
      };
      // Heartbeat
      const heartbeat = createHeartbeat(meta.id, entry, {
        registry: appRegistry(),
        membership,
        startup: (register) => registryStartup.run("register the app", register),
        beforeWrite: async (force = false) => {
          const current = force ? null : await getApp(meta.id);
          if (appSkills && skillsManifestHash)
            await publishSkills({
              force: force || usesLegacyCatalogRenewal("ai.app_skill_catalogs"),
              verify:
                current?.skills?.manifestHash === skillsManifestHash
                  ? () => appCatalogExists("ai.app_skill_catalogs", meta.id, skillsManifestHash)
                  : undefined,
              onMissing: () => log.warn("Published Skill catalog is missing; republishing", { appId: meta.id }),
            });
        },
        onError: (error) =>
          log.error("Registry heartbeat failed", {
            appId: meta.id,
            error,
          }),
        onStale: (error) => {
          log.error("Registry heartbeat could not renew the app lease; restarting", {
            appId: meta.id,
            error,
          });
          process.exit(1);
        },
      });
      const capabilityEntry: CapabilityRegistryRecord | undefined = compiledCapabilities
        ? {
            appId: meta.id,
            manifest: compiledCapabilities.manifest,
            presentation: compiledCapabilities.presentation,
          }
        : undefined;
      const capabilityHeartbeat = capabilityEntry
        ? createHeartbeat(meta.id, capabilityEntry, {
            key: `capabilities/${meta.id}`,
            registry: capabilityRegistry(),
            membership,
            startup: (register) => registryStartup.run("register its capabilities", register),
            onError: (error) =>
              log.error("Capability registry heartbeat failed", {
                appId: meta.id,
                error,
              }),
            onStale: (error) => {
              log.error("Capability registry lease expired; restarting", {
                appId: meta.id,
                error,
              });
              process.exit(1);
            },
          })
        : undefined;
      cleanup.push(async () => {
        await capabilityHeartbeat?.stop();
      });
      cleanup.push(() => heartbeat.stop());
      cleanup.push(() => membership.leave());

      // Runtime context — start the registry watcher so middleware.runtime() and
      // the lifecycle context below see populated cluster state. Idempotent: the
      // watcher is a module-level singleton, only one runs per process.
      cleanup.push(() => stopRuntimeWatcher());
      await registryStartup.run("read the registered apps", ensureRuntimeWatcher);
      if (!isDevelopment) {
        await loadOwnFirstStyles();
        loadSharedFirstStyles(sharedStylesheetVersion);
      }

      // Build Hono server. Framework owns these mounts (registered first so
      // they take precedence over any catch-all in the user's fetch):
      //   /_ssr/*                 island chunks (SSR adapter)
      //   /public/*               serveStatic + terminal 404
      //   /api/_internal/capabilities/v1/* when capabilities are declared
      //   /api/_internal/widgets/v1/*     when widget handlers are bound
      //   /_internal/sync/*       process-local sync operations (admin only)
      //   /cli/plugins/<name>/*   `cld` plugins, when `cli` modules are declared
      //   <opts.openapi>          OpenAPI JSON spec, when both opts.openapi
      //                            and startOpts.openapi are set
      const ssrMountPath = config.basePath ? `${config.basePath}/_ssr` : "/_ssr";

      // Framework-owned mounts answer before the app's router ever runs, so the
      // app middleware cannot report their template. Without this, every hashed
      // island chunk would land in telemetry as its own route.
      const invocationApp = { getApp: async (id: string) => (id === meta.id ? meta : null) };
      const publicSurface = createPublicSurfaceHandler(opts.public ? publicRouter : undefined, isDevelopment);
      // A process serves one immutable production build; hash its final public output once, lazily.
      let pwaAssets: ReturnType<typeof readPwaStaticAssets> | undefined;
      const server = new Hono<AuthContext>()
        .use("*", (c, next) => {
          renderRequestPoolBusy(() => ssr.error(c, 503, { layout: "minimal" }));
          return next();
        })
        .use("*", sessionOriginGuard(opts.sessionlessRoutes))
        // A GET reads the AI configuration once, however many of its parts ask (`readAiConfigOnce`).
        .use("*", aiConfigRequestScope)
        .all(PUBLIC_SURFACE_PREFIX, publicSurface)
        .all(`${PUBLIC_SURFACE_PREFIX}/*`, publicSurface)
        .use("*", routeTemplate)
        .get(APP_READINESS_PATH, () => appReadinessResponse(meta.id))
        .get(PWA_ASSET_MANIFEST_PATH, async (c) => {
          c.header("Cache-Control", "no-store");
          if (isDevelopment) return c.json([]);
          try {
            pwaAssets ??= readPwaStaticAssets(dirname(Bun.main), meta.id, ssrMountPath, buildMetadata.release);
            return c.json(await pwaAssets);
          } catch (error) {
            pwaAssets = undefined;
            throw error;
          }
        })
        .get(FIRST_STYLES_PATH, async (c) => {
          const catalog = Bun.file(firstStylesFile());
          return isDevelopment || !(await catalog.exists())
            ? c.notFound()
            : new Response(catalog, { headers: { "Cache-Control": "no-store" } });
        })
        .route(ssrMountPath, routes(config))
        .all(`${ssrMountPath}/*`, (c) => c.notFound())
        .all("/public/*", servePublicAsset(isDevelopment, sharedStylesheetVersion(buildMetadata.release), opts.id))
        .use(
          "/_internal/sync/*",
          requireInvocation(
            (c) => ({
              targetAppId: meta.id,
              operation: syncInvocationOperation(c.req.method, new URL(c.req.url).pathname.slice("/_internal/sync".length)),
              schemaHash: null,
            }),
            invocationApp,
          ),
        )
        .use("/_internal/sync/*", (c, next) =>
          auth.requireOAuthScope(...(c.req.method === "GET" || c.req.method === "HEAD" ? ["read", "admin"] : ["admin"]))(c, next),
        )
        .use("/_internal/sync/*", async (c, next) => {
          if (!c.get("user")?.roles.includes("admin")) return c.json({ message: "Insufficient permissions" }, 403);
          return next();
        })
        .use(
          "/_internal/settings/*",
          requireInvocation(
            (c) => ({
              targetAppId: meta.id,
              operation: settingsInvocationOperation(c.req.method, new URL(c.req.url).pathname.slice("/_internal/settings/".length)),
              schemaHash: null,
            }),
            invocationApp,
          ),
        )
        .route("/_internal/settings", createSettingsOpsRoutes(Object.keys(opts.settings ?? {})))
        .route("/_internal/sync", createSyncOpsRoutes(getProcessSync));

      if (installable) server.route("/", createInstallableRoutes(meta.id, installable));

      if (compiledCapabilities?.subscribes.size)
        server.route("/api/_internal/events/v1", createAppEventDeliveryRoutes(compiledCapabilities));

      if (compiledCapabilities) {
        if (startOpts.capabilities?.code?.owners?.length)
          server.route("/api/_internal/capabilities/v1/code-owner", createCodeOwnerRoutes(meta.id, startOpts.capabilities));
        server.route("/api/_internal/capabilities/v1/app-queries", createAppQueryRoutes(compiledCapabilities));
        server.route("/api/_internal/capabilities/v1/app-capabilities", createAppCapabilityRoutes(compiledCapabilities));
        const invoke = async (c: Context<AuthContext>, kind: "query" | "action" | "review") =>
          withCapabilityRequestTimeout(c, kind, async () => {
            // Framework-owned endpoints run before the app's settings middleware,
            // so the operator default is read directly instead of via a snapshot.
            const requestLocale = resolveLocale(c.req.raw.headers, await get<string>("app.locale"));
            const messages = capabilityMessages(requestLocale);
            const parsedBody = await readBoundedJson(c.req.raw, CAPABILITY_MAX_REQUEST_BYTES);
            if (!parsedBody.ok) {
              const message = parsedBody.reason === "too_large" ? messages.requestTooLarge : messages.requestBodyJson;
              return c.json({ code: CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed, message }, 400);
            }
            const parsedCall = CapabilityInvocationBodySchema.safeParse(parsedBody.data);
            if (!parsedCall.success)
              return c.json({ code: CAPABILITY_FRAMEWORK_ERROR_CODES.validationFailed, message: messages.requestInputOnly }, 400);
            const body = parsedCall.data;
            const widgetSize = c.req.header(CAPABILITY_WIDGET_SIZE_HEADER);
            const actor = c.get("actor");
            const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
            const idempotencyKey = c.req.header("idempotency-key") || undefined;
            const invocation = {
              compiled: compiledCapabilities,
              localId: c.req.param("capabilityId") ?? "",
              ...body,
              expectedSchemaHash: c.req.header("x-cloud-capability-schema-hash") ?? null,
              context: {
                query: createNestedCapabilityQuery(c.req.raw),
                authority: auth.getAuthority(c),
                actor,
                accessSubject: c.get("accessSubject"),
                user,
                idempotencyKey,
                locale: requestLocale,
                ...(kind === "query" && isDashboardWidgetSize(widgetSize) ? { widget: { size: widgetSize } } : {}),
                requestId: normalizeInvocationRequestId(c.req.header("x-request-id")) ?? crypto.randomUUID(),
                origin: CapabilityOriginSchema.catch("http").parse(c.req.header(CAPABILITY_ORIGIN_HEADER)),
                signal: c.req.raw.signal,
              },
              onUnexpectedError: (error: unknown) =>
                log.error(kind === "review" ? "Capability review failed" : "Capability execution failed", {
                  appId: meta.id,
                  kind,
                  capabilityId: c.req.param("capabilityId") ?? "",
                  error,
                }),
            };
            const result =
              kind === "review" ? await reviewCompiledCapability(invocation) : await invokeCompiledCapability({ ...invocation, kind });
            const operation = kind === "action" ? compiledCapabilities.actions.get(invocation.localId) : undefined;
            const serialized = serializeCapabilityProviderResult(result, {
              review: kind === "review",
              nonIdempotentAction: kind === "action" && operation?.manifest.idempotency === "none",
              viewLevel: capabilityViewLevel(c.req.raw.headers),
              locale: requestLocale,
            });
            return new Response(serialized.body, {
              status: serialized.status,
              headers: { "content-type": "application/json" },
            });
          });
        const capabilityAuth = (kind: "queries" | "actions", review = false) =>
          requireInvocation((c) => {
            const localId = c.req.param("capabilityId") ?? "";
            const operation = kind === "queries" ? compiledCapabilities.queries.get(localId) : compiledCapabilities.actions.get(localId);
            if (!operation) return null;
            const requestedOperation = c.req.header("x-cloud-invocation-operation");
            const invocationOperation =
              kind === "queries" &&
              requestedOperation === searchInvocationOperation &&
              "universalSearch" in operation.manifest &&
              operation.manifest.universalSearch
                ? searchInvocationOperation
                : capabilityInvocationOperation(kind, localId, review);
            return {
              targetAppId: meta.id,
              operation: invocationOperation,
              schemaHash: operation.manifest.schemaHash,
            };
          }, invocationApp);
        for (const kind of ["queries", "actions"] as const) {
          server.post(
            `/api/_internal/capabilities/v1/streams/${kind}/:capabilityId/:verb`,
            kind === "queries" ? auth.readOnly : auth.requireOAuthScope("write", "admin"),
            capabilityAuth(kind),
            auth.requireOAuthScope(kind === "queries" ? "read" : "write", "admin"),
            async (c) => {
              const actor = c.get("actor");
              return invokeCapabilityStream({
                compiled: compiledCapabilities,
                kind,
                localId: c.req.param("capabilityId") ?? "",
                verb: c.req.param("verb") ?? "",
                request: c.req.raw,
                context: {
                  authority: auth.getAuthority(c),
                  actor,
                  accessSubject: c.get("accessSubject"),
                  user: actor.kind === "user" ? actor.user : actor.delegatedUser,
                  locale: resolveLocale(c.req.raw.headers, await get<string>("app.locale")),
                  requestId: normalizeInvocationRequestId(c.req.header("x-request-id")) ?? crypto.randomUUID(),
                  origin: CapabilityOriginSchema.catch("http").parse(c.req.header(CAPABILITY_ORIGIN_HEADER)),
                  signal: c.req.raw.signal,
                },
              });
            },
          );
        }
        const capabilityReadScope = auth.requireOAuthScope("read", "admin");
        const capabilityWriteScope = auth.requireOAuthScope("write", "admin");
        server.post(
          "/api/_internal/capabilities/v1/queries/:capabilityId",
          auth.readOnly,
          capabilityAuth("queries"),
          capabilityReadScope,
          (c) => invoke(c, "query"),
        );
        server.post("/api/_internal/capabilities/v1/actions/:capabilityId", capabilityAuth("actions"), capabilityWriteScope, (c) =>
          invoke(c, "action"),
        );
        server.post(
          "/api/_internal/capabilities/v1/actions/:capabilityId/review",
          auth.readOnly,
          capabilityAuth("actions", true),
          capabilityReadScope,
          (c) => invoke(c, "review"),
        );
      }

      if (startOpts.widgets) {
        const declaredWidgetIds = new Set(meta.widgets?.map((widget) => widget.id) ?? []);
        for (const widgetId of Object.keys(startOpts.widgets)) {
          if (!declaredWidgetIds.has(widgetId)) throw new Error(`Widget handler "${widgetId}" is not declared by app "${meta.id}"`);
        }
        server.get(
          "/api/_internal/widgets/v1/:widgetId",
          requireInvocation((c) => {
            const widgetId = c.req.param("widgetId") ?? "";
            if (!declaredWidgetIds.has(widgetId) || !startOpts.widgets?.[widgetId]) return null;
            return { targetAppId: meta.id, operation: widgetInvocationOperation(widgetId), schemaHash: null };
          }, invocationApp),
          auth.requireOAuthScope("read", "admin"),
          runtimeMiddleware(),
          settingsMiddleware(),
          async (c) => {
            const widgetId = c.req.param("widgetId") ?? "";
            const handler = startOpts.widgets?.[widgetId];
            const declaration = meta.widgets?.find((widget) => widget.id === widgetId);
            if (!handler || !declaration) return c.json({ message: "Widget not found" }, 404);
            setWidgetRequest(c, declaration);
            return handler(c, async () => {});
          },
        );
      }

      cleanup.push(bindResourceAppAccess(meta.id, opts.access));
      server.route(RESOURCE_ACCESS_PATH, createResourceAppAccessRoutes(meta));
      if (meta.id !== "core" && meta.id !== "gateway") server.route(APP_MIGRATION_TRIGGER_PATH, createAppMigrationTriggerRoutes(meta.id));
      acceptAppAccessConnections();
      cleanup.push(() => stopAppAccessConnections());
      if (meta.access?.kind === "grants") {
        server.route(appAccessManagementPath(meta), createOwnedAppAccessRoutes(meta, opts.access?.canManage));
      }
      server.use(
        "*",
        requireAppAccess(
          meta,
          (c) => ssr.appAccessDenied(c, meta),
          (c) => ssr.error(c, 503, { layout: "minimal" }),
        ),
      );

      if (opts.cli && cliModules.length > 0) server.route(CLOUD_CLI_PLUGIN_ROUTE, createCliPluginRoutes(meta.id, opts.cli));

      // OpenAPI spec mount. Registered on the framework server (before the
      // user-fetch catch-all below) so it bypasses any auth / rate-limit
      // middleware on the api router — the spec must stay reachable without
      // a session for legacy apps. Declared app access is enforced above.
      if (advertiseOpenapi) {
        const spec = await openApiDocument(startOpts.openapi!, meta, opts.openapi!);
        server.get(opts.openapi!, (c) => c.json(spec));
      }

      // User's fetch handles everything else. The framework doesn't inject any
      // context vars here — the user's router is expected to register the
      // middlewares it needs (middleware.runtime, middleware.settings, …).
      //
      // env is threaded through so Bun-specific helpers inside the user's
      // router still work — most importantly `upgradeWebSocket` from hono/bun,
      // which reads the Bun server off `c.env`.
      server.all("*", (c) => Promise.resolve(startOpts.fetch(c.req.raw, c.env)));

      // Maintenance stage „Ruhe“: before any background work starts, so it starts quiet when quiesce is on.
      const quiesce = await startMaintenanceQuiesce({
        appId: meta.id,
        instanceId: membership.instanceId,
        onDrainErrors: (errors) =>
          log.warn("Background work did not drain completely for maintenance quiesce", {
            appId: meta.id,
            errors,
          }),
        onResumeFailed: (errors) => {
          log.error("Background work could not resume after maintenance quiesce; restarting", {
            appId: meta.id,
            errors,
          });
          void shutdown().finally(() => process.exit(1));
        },
        onResumeRetry: ({ error, attempt, retryInMs }) =>
          log.warn("Background work could not resume after maintenance quiesce; retrying", {
            appId: meta.id,
            attempt,
            retryInMs,
            error,
          }),
        onReportError: (error) =>
          log.warn("Maintenance quiesce status unavailable", {
            appId: meta.id,
            error,
          }),
      });
      cleanup.push(() => quiesce.stop());

      // Lifecycle
      const cloudCtx: CloudLifecycleContext = {
        logger,
        settings: { get, set },
        runtime: getCurrentRuntime(),
        sync: processSync.sync,
      };

      let stopNotificationRegistration: (() => void) | undefined;
      cleanup.push(() => stopNotificationRegistration?.());
      let workloadCredential: ReturnType<typeof createAppWorkloadCredential> | undefined;
      cleanup.push(() => workloadCredential?.stop());
      const stopLifecycle = startOpts.lifecycle?.stop;
      if (stopLifecycle) cleanup.push(() => stopLifecycle(cloudCtx));

      const startOutbox = async () => {
        const stopLiveOutbox = await startLiveOutbox(meta.id);
        if (stopLiveOutbox) cleanup.push(stopLiveOutbox);
        const stopAppEvents = await startAppEventDelivery(meta.id);
        if (stopAppEvents) cleanup.push(stopAppEvents);
      };
      // An application fails before any setup when Core has not created the platform outbox yet.
      // Core creates it in its own setup, so it starts publishing after that.
      if (meta.id !== "core") await startOutbox();

      cleanup.push(await startLinksRuntime(meta.id));

      if (!startOpts.skipSetup && startOpts.lifecycle?.setup) {
        log.info(`Setup: ${meta.id}`);
        const setup = startOpts.lifecycle.setup;
        await runSetupExclusively(meta.id, () => setup(cloudCtx));
      }
      if (meta.id === "core") await startOutbox();

      stopNotificationRegistration = await startNotificationDefinitionRegistration(meta.id, notifications);

      await loadSettingsCache(AbortSignal.timeout(settingsStartupBudget));

      // After Core's setup created its tables, before the registry can route a call: a new meaning of a reused ID
      // never runs under an earlier approval.
      if (compiledCapabilities) await applyCapabilityRevisions(meta.id, compiledCapabilities.manifest);
      // The instance can obtain its credential before workers run; routes remain undiscoverable.
      await registryStartup.run("register this instance", membership.register);
      workloadCredential = createAppWorkloadCredential({
        appId: meta.id,
        instanceId: membership.instanceId,
        onRecovered: () => log.info("App workload credential refresh recovered", { appId: meta.id }),
        onUnavailable: (reason) => {
          if (reason === "release_unavailable") {
            log.warn("Workload credential release was not confirmed; Core will reconcile after removal", { appId: meta.id });
          } else {
            log.error("App workload credential unavailable; background invocation is disabled", { appId: meta.id, reason });
          }
        },
      });
      // The NATS request has a five-second timeout; an outage leaves workers fail-closed.
      await workloadCredential.start();

      if (startOpts.lifecycle?.start) {
        log.info(`Start: ${meta.id}`);
        await startOpts.lifecycle.start(cloudCtx);
      }
      cleanup.push(await startPreviewsRuntime());

      // Provision resources declared during application setup before exposing readiness.
      await registryStartup.run("prepare its NATS resources", () => processSync.sync.ready());

      // Only advertise after setup, workers, and their declared resources are ready.
      // Publish supporting entries first; the app entry makes them discoverable.
      await publishSkills().catch((error: unknown) => {
        throw new Error(`App "${meta.id}" could not write its Skills to PostgreSQL: ${errorText(error)}`, { cause: error });
      });
      await capabilityHeartbeat?.start();
      await heartbeat.start();
      log.info(`Registered "${meta.id}"`, { baseUrl });

      // Graceful shutdown
      shutdown = () =>
        (shutdownPromise ??= (async () => {
          log.info(`Stopping: ${meta.id}`);
          try {
            // Bun's stop waits for open WebSockets, so they close first. Live delivery and every
            // dependency stay up until the accepted requests have finished.
            stopLiveEngines();
            stopAppAccessConnections();
            await http.stop();
          } finally {
            await stopStartedResources();
          }
        })());

      const stopAndExit = () =>
        void shutdown().then(
          () => process.exit(0),
          (error: unknown) => {
            log.error("HTTP shutdown failed", { appId: meta.id, error });
            process.exit(1);
          },
        );
      process.on("SIGTERM", stopAndExit);
      process.on("SIGINT", stopAndExit);

      return {
        hostname: "0.0.0.0",
        port,
        development: isDevelopment,
        idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
        fetch: (request, bunServer) =>
          http.fetch(request, bunServer, (request) => withRequestSql(request, () => server.fetch(request, bunServer))),
      };
    } catch (error) {
      if (error instanceof RegistryStartupEndedError) {
        // Releases that need the silent registry would only wait again; the leases in NATS end by themselves.
        await Promise.race([stopStartedResources(), Bun.sleep(UNANSWERED_START_CLEANUP_MS)]);
        process.exit(1);
      }
      await stopStartedResources();
      throw error;
    }
  };

  return {
    ssr,
    plugin,
    config,
    meta,
    baseUrl: opts.baseUrl,
    public: publicRouter,
    publicSsr: <T extends object = object>(template: NonNullable<SsrOptions<T>["template"]>) => {
      if (!opts.public) throw new Error(`App "${opts.id}" uses publicSsr without declaring public: true`);
      const site = createSsrConfig<T>({ ...islandBuild, basePath: "", template });
      publicRouter.route("/_ssr", routes(site.config));
      publicRouter.all("/_ssr/*", (c) => c.notFound());
      return { html: site.html };
    },
    start,
    get sync() {
      return getProcessSync();
    },
    // Phantom — see AppDefinition._settings doc. Do not read at runtime.
    _settings: undefined as unknown as S,
    settings: createSettingsAPI<S>(),
    notifications,
  };
};
