import { canonicalRoute, isOwnAppPath } from "../_internal/app-path";
import { hasAnyAppRole } from "../_internal/app-roles";
import type { RuntimeAppMeta } from "../contracts/app";
import { panelProviderNeedsConsent } from "../contracts/panel-context-plain";
import { isPwaPartId } from "../contracts/pwa-paths";
import type { User } from "../contracts/shared";
import { resolveAppPresentation } from "../shared/app-presentation";

export type VisibleNavigationApp = RuntimeAppMeta & {
  nav: NonNullable<RuntimeAppMeta["nav"]>;
};

export type RuntimeRouteMatch = {
  app: RuntimeAppMeta;
  prefix: string;
};

/**
 * Resolves the app owning the most specific registered prefix for a path, as the gateway routes it (`matchRoute` in
 * `packages/gateway/src/trie.ts`): by whole segments, empty segments not counted, so `/a//b` is `/a/b`; and a path
 * below `/app/<id>` belongs only to the app `<id>`.
 */
export const resolveRuntimeRoute = (apps: readonly RuntimeAppMeta[], pathname: string): RuntimeRouteMatch | undefined => {
  const path = canonicalRoute(pathname.split(/[?#]/, 1)[0] || "/");
  const match = apps
    .flatMap((app) => app.routes.map((route) => ({ app, prefix: canonicalRoute(route) })))
    .filter(({ prefix }) => prefix === "/" || path === prefix || path.startsWith(`${prefix}/`))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
  const [first, second] = path.split("/").filter(Boolean);
  return first === "app" && second && match?.app.id !== second ? undefined : match;
};

/** True when a path is owned by an app other than the current caller. */
export const hasDedicatedRuntimeRoute = (apps: readonly RuntimeAppMeta[], pathname: string, currentAppId: string): boolean => {
  const match = resolveRuntimeRoute(apps, pathname);
  return !!match && match.app.id !== currentAppId;
};

/** Apps rendered in the navigation for a given authenticated user. */
export const visibleNavigationApps = (apps: readonly RuntimeAppMeta[], user: User | undefined): VisibleNavigationApp[] =>
  apps.filter(
    (app): app is VisibleNavigationApp =>
      !!app.nav && app.nav.section !== "hidden" && (!app.nav.requiresAuth || !!user) && hasAnyAppRole(user, app.nav.requiresRoles),
  );

export type VisiblePwaPart = RuntimeAppMeta & { pwa: NonNullable<RuntimeAppMeta["pwa"]> };

/**
 * Parts of the mobile app the user may see, localized. Parts with `pwa.order` come first, ascending, the rest
 * follow; equal positions sort by name. Empty without a user. The roles are coarse visibility like the navigation's;
 * part routes and services still authorize.
 */
export const visiblePwaParts = (apps: readonly RuntimeAppMeta[], user: User | undefined, locale: string): VisiblePwaPart[] => {
  if (!user) return [];
  // Like the gateway, which routes /pwa/<id> only to a valid part id that claims it.
  return apps
    .filter(
      (app): app is VisiblePwaPart =>
        !!app.pwa && isPwaPartId(app.id) && app.routes.includes(app.pwa.href) && hasAnyAppRole(user, app.pwa.requiresRoles),
    )
    .map((app) => resolveAppPresentation(app, locale))
    .sort(
      (a, b) =>
        (a.pwa.order ?? Number.POSITIVE_INFINITY) - (b.pwa.order ?? Number.POSITIVE_INFINITY) ||
        a.name.localeCompare(b.name, locale) ||
        a.id.localeCompare(b.id),
    );
};

export type PanelProvider = {
  id: string;
  label: string;
  icon: string;
  href: string;
  appName: string;
  consent: boolean;
  order?: number;
  /** The panel works on a resource's Code with the person; shared Code pages offer it as "Edit with …". */
  code?: true;
};

/** Authorized presentation only: the panel route still authorizes every request. */
export const visiblePanelProviders = (apps: readonly RuntimeAppMeta[], user: User | undefined, locale: string): PanelProvider[] => {
  if (!user) return [];
  return apps
    .flatMap((app) => {
      if (!app.panel || !isOwnAppPath(app.panel.href, app.routes) || !hasAnyAppRole(user, app.panel.requiresRoles)) return [];
      const presentation = resolveAppPresentation(app, locale);
      const panel = presentation.panel;
      return panel
        ? [
            {
              id: app.id,
              label: panel.label,
              icon: panel.icon,
              href: panel.href,
              appName: presentation.name,
              consent: panelProviderNeedsConsent(app.id),
              ...(app.panel.order !== undefined ? { order: app.panel.order } : {}),
              ...(app.panel.code === true ? { code: true as const } : {}),
            },
          ]
        : [];
    })
    .sort(
      (a, b) =>
        (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY) ||
        a.label.localeCompare(b.label, locale) ||
        a.id.localeCompare(b.id),
    );
};
