import type { AppAdminNavigationGroup, AppAppearance, AppAppearanceColor, AppPanel, AppPresentationCatalog, AppSearchLink } from "./app";
import type { AppAccessRule } from "./app-access";
import type { CapabilityManifest, CapabilityPresentationCatalog } from "./capabilities";
import type { AppInstallable } from "./installable";
import type { PlatformPermission } from "./outgoing-mail";
import type { Role } from "./shared";
import type { DashboardWidgetPresentation, DashboardWidgetSize, WidgetSettingsDeclaration } from "./widgets";

/**
 * App-registry entry type. Populated internally by `defineApp()` + the
 * heartbeat runtime. Values are validated before publication and once per observed NATS revision
 * because readers may encounter records from older or interrupted runtimes.
 */

export type AppRegistryNav = {
  href: string;
  match?: string;
  section: "primary" | "more" | "hidden";
  requiresAuth?: boolean;
  requiresRoles?: Role[];
  badge?: string;
  adminHref?: string;
};

export type AppRegistryPwaPart = {
  href: string;
  requiresRoles?: Role[];
  /** Count route for the part's sidebar entry; older readers ignore it. */
  badge?: string;
  /** Summary route for the part's line on Start; older readers ignore it. */
  summary?: string;
  /** Position among the parts; older readers ignore it. */
  order?: number;
};

export type AppRegistryCapabilitySummary = {
  protocolVersion: number;
  manifestHash: string;
};

/** Validated Capability manifest joined to its matching live app lease. */
export type CapabilityRegistryEntry = {
  appId: string;
  appName: string;
  appIcon: string;
  appAccent?: AppAppearanceColor;
  appDescription: string;
  endpoint: string;
  manifest: CapabilityManifest;
  presentation?: CapabilityPresentationCatalog;
  /** The app's own name and description overlays, so capability consumers can present the app in the reader's locale. */
  appPresentation?: AppPresentationCatalog;
};

export type AppRegistryLegalLink = {
  label: string;
  href: string;
  icon?: string;
};

/** A widget declaration as the registry carries it; see `WidgetEndpoint`. Older apps send only `id` and `path`. */
export type AppRegistryWidget = {
  /** Per-entry setting declaration, validated again when listed. */
  settings?: WidgetSettingsDeclaration;
  id: string;
  /** Absolute path on the app's HTTP service, e.g. "/api/quotes/widget/random". */
  path: string;
  title?: string;
  description?: string;
  sizes?: readonly DashboardWidgetSize[];
  defaultSize?: DashboardWidgetSize;
  suggest?: boolean;
  requiresRoles?: readonly Role[];
  /** @deprecated Read only to convert dashboard boards saved before sizes existed. */
  presentation?: DashboardWidgetPresentation;
};

export type AppRuntimeMetadata = {
  /** Cloud version of the running app. Missing on apps built before versions were baked in. */
  version?: string;
  release: string;
  syncVersion: string;
};

export type AppRegistryEntry = {
  /** Opt-in public site, served only through the app public router. */
  public?: true;
  access?: AppAccessRule;
  platformPermissions?: readonly PlatformPermission[];
  id: string;
  /** Shared object-store package; omitted means the app ID. */
  package?: string;
  name: string;
  icon: string;
  description: string;
  presentation?: AppPresentationCatalog;
  appearance?: AppAppearance;
  baseUrl: string;
  /** Build metadata reported by the running app. Missing on older app releases. */
  runtime?: AppRuntimeMetadata;
  /** Version of the signed calls between applications that the running app speaks. Missing on older app releases. */
  invocationVersion?: number;
  /** Process start time (epoch ms) reported by the running app; the registry cannot know it. */
  startedAt?: number;
  /**
   * Top-level URL prefixes the gateway routes to this app. The gateway
   * builds a prefix-trie from these strings, no derivation or heuristics.
   */
  routes: readonly string[];
  nav?: AppRegistryNav;
  adminNav?: AppAdminNavigationGroup[];
  capabilities?: AppRegistryCapabilitySummary;
  skills?: { manifestHash: string };
  legalLinks?: AppRegistryLegalLink[];
  searchLinks?: readonly AppSearchLink[];
  /** The app's part of the mobile app (preview); `href` is `/pwa/<id>`. Older readers ignore it. */
  pwa?: AppRegistryPwaPart;
  installable?: AppInstallable;
  /** Optional panel declaration; older readers ignore it. */
  panel?: AppPanel;
  widgets?: AppRegistryWidget[];
  /** Setting keys declared by this app. Used by admin tooling to avoid treating live app-owned settings as legacy. */
  settingKeys?: readonly string[];
  /** Gateway-relative URL where this app serves its OpenAPI JSON spec. */
  openapi?: string;
  /** Names of the `cld` modules this app serves under `/cli/plugins/<name>`. */
  cliModules?: readonly string[];
};
