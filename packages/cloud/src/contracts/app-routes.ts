import { type AppInstallable, validateInstallable } from "./installable";
import { PWA_SHELL_APP_ID } from "./pwa";
import { isPwaPartId, PWA_AUTH_PATH } from "./pwa-paths";
import type { AppRegistryEntry } from "./registry";

/**
 * How the gateway chooses the application for a path, in one place: which route declarations it accepts (valid
 * prefixes, the /app/<id> and /pwa reservations, the first of duplicate prefixes) and the longest-prefix match over
 * them. The gateway routes with it; a page that sends something to an application's path asks it who receives it.
 *
 * @internal Platform routing for the gateway and Core; applications have no contract on this module.
 */

// ─── Route table from registry ──────────────────────────────────────────────
//
// Each app declares its own top-level URL prefixes via `defineApp({ routes })`.
// The gateway builds a longest-prefix-match trie and enforces the shared
// /app/<id> ownership and /pwa reservations, including for older app records.
//
// Standard apps follow a four-prefix convention (`/api/<id>`, `/app/<id>`,
// `/admin/<id>`, `/public/<id>`). Specials (core, oauth, gateway-ops) list
// whatever top-level paths they actually own (e.g. `/auth`, `/oauth`,
// `/.well-known/openid-configuration`, `/legal/terms`, `/`).

export type AppRoute = { prefix: string; appId: string; baseUrl: string; installable?: AppInstallable };
export type AppRouteWarning = {
  appId: string;
  prefix: string;
  reason: "invalid_prefix" | "duplicate_prefix" | "reserved_prefix";
  detail: string;
};
export type AppRouteBuildResult = {
  routes: AppRoute[];
  warnings: AppRouteWarning[];
};

const ROUTER_APP_IDS = new Set(["gateway", "gateway-router"]);

// The route trie ignores empty segments, so `//pwa/x/` routes like `/pwa/x`.
// Canonicalize first, so the reserved and duplicate checks see what the trie routes.
const normalizePrefix = (prefix: string): string | null => {
  const trimmed = prefix.trim();
  if (!trimmed.startsWith("/") || /[%\\?#\s]/.test(trimmed) || trimmed.split("/").some((part) => part === "." || part === ".."))
    return null;
  return `/${trimmed.split("/").filter(Boolean).join("/")}`;
};

// The mobile app has its own ownership rules: `/pwa` belongs to the shell,
// `/pwa/_auth` to Core and `/pwa/<id>` to app <id>. Anything else under `/pwa`
// would put a page or a service worker of one app inside another's part, so the
// gateway skips it, also for apps on an older @k2b/cloud without that guard.
const mayClaimPwaPrefix = (appId: string, prefix: string): boolean => {
  if (prefix !== "/pwa" && !prefix.startsWith("/pwa/")) return true;
  if (prefix === "/pwa") return appId === PWA_SHELL_APP_ID;
  if (prefix === PWA_AUTH_PATH) return appId === "core";
  return prefix === `/pwa/${appId}` && isPwaPartId(appId);
};

/** @internal Platform routing; not an application contract. */
export const buildAppRoutesDetailed = (apps: AppRegistryEntry[]): AppRouteBuildResult => {
  const warnings: AppRouteWarning[] = [];
  const seen = new Map<string, AppRoute>();
  const routes: AppRoute[] = [];

  const sortedApps = apps.filter((app) => !ROUTER_APP_IDS.has(app.id)).sort((a, b) => a.id.localeCompare(b.id));

  for (const app of sortedApps) {
    const installable = app.installable === undefined ? undefined : validateInstallable(app.id, app.routes, app.installable);
    if (installable === null) {
      warnings.push({
        appId: app.id,
        prefix: "",
        reason: "invalid_prefix",
        detail: "Invalid installable declaration; no routes accepted.",
      });
      continue;
    }
    for (const rawPrefix of app.routes) {
      const prefix = normalizePrefix(rawPrefix);
      if (!prefix) {
        warnings.push({
          appId: app.id,
          prefix: rawPrefix,
          reason: "invalid_prefix",
          detail: "Route prefixes must be absolute paths without encoding, backslashes, whitespace, dot segments, queries or fragments.",
        });
        continue;
      }

      const segments = prefix.split("/");
      // This namespace has a canonical owner even for old records, absent owners, and rejected declarations.
      // Otherwise a root/ancestor fallback or a legacy deeper prefix could serve a page in another app's PWA.
      if (segments[1] === "app" && (segments[2] ? segments[2] !== app.id : prefix === "/app")) {
        warnings.push({ appId: app.id, prefix, reason: "reserved_prefix", detail: "Only app <id> may route below /app/<id>." });
        continue;
      }
      if (!mayClaimPwaPrefix(app.id, prefix)) {
        warnings.push({
          appId: app.id,
          prefix,
          reason: "reserved_prefix",
          detail: "Only the mobile app shell, Core and the app's own part may route below /pwa.",
        });
        continue;
      }

      const duplicate = seen.get(prefix);
      if (duplicate) {
        warnings.push({
          appId: app.id,
          prefix,
          reason: "duplicate_prefix",
          detail: `Already owned by ${duplicate.appId}.`,
        });
        continue;
      }

      const route: AppRoute = { prefix, appId: app.id, baseUrl: app.baseUrl, ...(installable ? { installable } : {}) };
      seen.set(prefix, route);
      routes.push(route);
    }
  }

  routes.sort((a, b) => a.prefix.localeCompare(b.prefix) || a.appId.localeCompare(b.appId));
  return { routes, warnings };
};

/** @internal Platform routing; not an application contract. */
export const buildAppRoutes = (apps: AppRegistryEntry[]): AppRoute[] => buildAppRoutesDetailed(apps).routes;

// ─── Prefix Trie for O(segments) route matching ─────────────────────────────

export type TrieNode = {
  segment: string;
  target: string | null;
  appId: string | null;
  children: Map<string, TrieNode>;
};

export type RouteEntry = { prefix: string; appId: string };

export type RouteTable = {
  root: TrieNode;
  installables: ReadonlyArray<{ appId: string; declaration: AppInstallable }>;
  version: number;
  builtAt: number;
  routeCount: number;
  routes: RouteEntry[];
};

export type MatchResult = {
  appId: string;
  baseUrl: string;
  matchedPrefix: string;
} | null;

type AppWithRoutes = {
  prefix: string;
  appId: string;
  baseUrl: string;
  installable?: AppInstallable;
};

let tableVersion = 0;

const createNode = (segment: string): TrieNode => ({
  segment,
  target: null,
  appId: null,
  children: new Map(),
});

/**
 * Build a new immutable route table from app route entries.
 * Each entry maps a path prefix to an app's baseUrl.
 * @internal Platform routing; not an application contract.
 */
export const buildRouteTable = (routes: AppWithRoutes[]): RouteTable => {
  const root = createNode("");
  const installables = new Map<string, AppInstallable>();

  for (const { prefix, appId, baseUrl, installable } of routes) {
    if (installable) installables.set(appId, installable);
    const segments = prefix.split("/").filter(Boolean);
    let current = root;

    for (const seg of segments) {
      let child = current.children.get(seg);
      if (!child) {
        child = createNode(seg);
        current.children.set(seg, child);
      }
      current = child;
    }

    // Mark this node as a route endpoint
    current.target = baseUrl;
    current.appId = appId;
  }

  tableVersion++;

  return {
    root,
    installables: [...installables].map(([appId, declaration]) => ({ appId, declaration })),
    version: tableVersion,
    builtAt: Date.now(),
    routeCount: routes.length,
    routes: routes.map((r) => ({ prefix: r.prefix, appId: r.appId })),
  };
};

/**
 * Match a URL path against the route table.
 * Returns the longest matching prefix's target.
 * O(path segments) — not O(routes).
 * @internal Platform routing; not an application contract.
 */
export const matchRoute = (table: RouteTable, pathname: string): MatchResult => {
  const segments = pathname.split("/").filter(Boolean);
  let current = table.root;
  let bestMatch: MatchResult = null;
  const matchedSegments: string[] = [];

  // Check root-level match (e.g., "/" route)
  if (current.target) {
    bestMatch = { appId: current.appId!, baseUrl: current.target, matchedPrefix: "/" };
  }

  for (const seg of segments) {
    const child = current.children.get(seg);
    if (!child) break;

    current = child;
    matchedSegments.push(seg);
    if (current.target) {
      bestMatch = { appId: current.appId!, baseUrl: current.target, matchedPrefix: `/${matchedSegments.join("/")}` };
    }
  }

  // Never let an ancestor (including Core's / fallback) answer another app's namespace.
  if (segments[0] === "app" && segments[1] && bestMatch?.appId !== segments[1]) return null;
  return bestMatch;
};

/**
 * The application the gateway routes `pathname` to among the registry's `apps` in this snapshot, or `null` when none
 * does. Also `null` when a declaration the gateway drops (an invalid or reserved prefix, the later of duplicate
 * prefixes) lies on the path, because which declaration wins then depends on what is registered when. A later
 * registration can still change the gateway's choice; whatever is sent there must be usable only by its addressee.
 * @internal Platform routing; not an application contract.
 */
export const appRouteOwner = (apps: readonly AppRegistryEntry[], pathname: string): string | null => {
  const { routes } = buildAppRoutesDetailed([...apps]);
  const accepted = new Set(routes.map((route) => `${route.appId} ${route.prefix}`));
  const path = pathname.split("/").filter(Boolean);
  const onPath = (prefix: string) =>
    prefix
      .trim()
      .split("/")
      .filter(Boolean)
      .every((segment, index) => path[index] === segment);
  const dropped = apps
    .filter((app) => !ROUTER_APP_IDS.has(app.id))
    .some((app) => app.routes.some((route) => !accepted.has(`${app.id} ${normalizePrefix(route)}`) && onPath(route)));
  return dropped ? null : (matchRoute(buildRouteTable(routes), pathname)?.appId ?? null);
};
