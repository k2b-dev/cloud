import { listLegalLinks, listWidgets } from "@k2b/cloud";
import { hasRole, type Role, type RuntimeAppMeta, type User, widgetKey } from "@k2b/cloud/contracts";
import { type AuthContext, auth, getLocale, getTimeZone } from "@k2b/cloud/server";
import { loadWidgetsWithin } from "@k2b/cloud/server/widgets-within";
import { getDisplayRuntimeContext, getLocalizedRuntimeContext, Layout } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import { dashboardSettingsService } from "../service";
import {
  DASHBOARD_COOKIE,
  type DashboardAppSummary,
  type DashboardBoardEntry,
  type DashboardCatalogWidget,
  defaultDashboardBoard,
  migrateLegacyDashboardLayout,
  normalizeDashboardShortcuts,
  normalizeLegacyDashboardLayout,
  splitDashboardBoard,
} from "../shared";
import DashboardHome from "./DashboardHome.island";
import { dashboardMessages } from "./messages";
import { widgetRequestOf } from "./widget-board";

/** Settings from the cookie that held them before they moved to the account; read once for people who never returned. */
const readLegacyCookie = (cookieHeader: string) => {
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${DASHBOARD_COOKIE}=([^;]+)`));
  if (!match?.[1]) return null;
  try {
    const value: unknown = JSON.parse(decodeURIComponent(match[1]));
    if (!value || typeof value !== "object") return null;
    const raw = value as Record<string, unknown>;
    return { shortcuts: normalizeDashboardShortcuts(raw.shortcuts), legacy: normalizeLegacyDashboardLayout(raw.hiddenWidgets, raw.layout) };
  } catch {
    return null;
  }
};

/**
 * How long the server render waits for the board's widgets before it sends the page; a widget that answers later
 * loads in the browser. Measured (20 calls each against the test Postgres): the slowest built-in handler's p95 is
 * 6.7 ms (spaces/today, CI run 45772333857, lines `widget-timing <app>/<widget>` of scripts/fixtures/widget-timing.ts;
 * weather was timed without a saved place, so without its forecast request, and gateway-ops/health was skipped in
 * that run), and Core's stream for four widgets is p95 0.9 ms, max 11.3 ms (line `widget-timing core/stream` of
 * packages/cloud/src/server/widgets-within.integration.test.ts). Earlier readings of 26.8–44.9 ms for Core's stream
 * came from no test that prints them, probably with the signing key made on the first call. Neither measure holds the network between Core and the apps;
 * 160 ms (about nine times 6.7 + 11.3) leaves that room. A widget that misses it is asked twice: by the server
 * render, which stops reading, and by the browser.
 */
const DASHBOARD_WIDGET_BUDGET_MS = 160;

const mayUse = (requiresRoles: readonly Role[], user: User) =>
  requiresRoles.length === 0 || requiresRoles.some((role) => hasRole(user, role));

const appIsAvailable = (app: RuntimeAppMeta, user: User) => {
  const nav = app.nav;
  if (!nav || nav.section === "hidden") return false;
  return !nav.requiresRoles?.length || mayUse(nav.requiresRoles, user);
};

export default ssr<AuthContext>(async (c) => {
  const { person: user } = auth.getCaller(c);
  if (!user) throw new Error("Only a person opens this page");
  const name = user.displayName || user.uid;
  const locale = getLocale(c);
  const { t } = dashboardMessages.resolve([locale]);
  const timeZone = getTimeZone(c);
  const now = new Date();
  const today = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: timeZone,
  }).format(now);
  // the greeting follows the hour in the person's time zone, as the date does
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: timeZone }).format(now));
  const greeting =
    hour >= 4 && hour < 11 ? t.greetingMorning({ name }) : hour >= 18 || hour < 4 ? t.greetingEvening({ name }) : t.greetingDay({ name });

  const [stored, widgets, legalLinks] = await Promise.all([
    dashboardSettingsService.get(user.id),
    listWidgets(locale),
    listLegalLinks(locale),
  ]);
  const runtimeApps = getLocalizedRuntimeContext(c).apps;
  const usable = new Set(getDisplayRuntimeContext(c).apps.map((app) => app.id));
  const apps = runtimeApps.filter((app) => usable.has(app.id));
  const availableApps: DashboardAppSummary[] = [
    ...apps
      .filter((entry) => appIsAvailable(entry, user))
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        icon: entry.icon,
        href: entry.nav?.href ?? entry.routes[0] ?? "#",
        description: entry.description,
        badge: entry.nav?.badge,
        accent: entry.appearance?.accent,
      })),
    ...(hasRole(user, "admin")
      ? [{ id: "admin", name: t.adminName, icon: "ti ti-settings", href: "/admin", description: t.adminDescription }]
      : []),
  ];
  const appHrefById = new Map(availableApps.map((entry) => [entry.id, entry.href]));
  const appAccentById = new Map(apps.map((entry) => [entry.id, entry.appearance?.accent]));
  const declared = widgets.map((widget) => ({ ...widget, key: widgetKey(widget.appId, widget.widgetId) }));
  // `requiresRoles` only decides what the gallery and the default board offer; each handler still authorizes.
  const catalog: DashboardCatalogWidget[] = declared
    .filter((widget) => usable.has(widget.appId) && mayUse(widget.requiresRoles, user))
    .map((widget) => ({
      key: widget.key,
      appId: widget.appId,
      appName: widget.appName,
      appIcon: widget.appIcon,
      appHref: appHrefById.get(widget.appId),
      appAccent: appAccentById.get(widget.appId),
      title: widget.title,
      description: widget.description,
      sizes: widget.sizes,
      defaultSize: widget.defaultSize,
      suggest: widget.suggest,
      ...(widget.capability ? { capability: true as const } : {}),
      ...(widget.settings ? { settings: widget.settings } : {}),
    }));
  const visible = new Set(catalog.map((widget) => widget.key));

  let shortcuts = stored.settings.shortcuts;
  let board: DashboardBoardEntry[] | null = stored.settings.board;
  if (stored.legacy) {
    ({ shortcuts, board } = await dashboardSettingsService.adoptMigratedBoard(
      user.id,
      migrateLegacyDashboardLayout(stored.legacy, declared, visible),
    ));
  } else if (!stored.exists) {
    const cookie = readLegacyCookie(c.req.raw.headers.get("Cookie") ?? "");
    if (cookie) {
      shortcuts = cookie.shortcuts;
      board = migrateLegacyDashboardLayout(cookie.legacy, declared, visible);
      await dashboardSettingsService.save(user.id, { shortcuts, board });
    }
  }
  const { shown, kept } = board ? splitDashboardBoard(board, catalog) : { shown: defaultDashboardBoard(catalog), kept: [] };
  // The widgets the board shows, asked through Core with the person's own credentials as the browser would ask them.
  // The person's own credentials ask; a request without any (none reaches this signed-in page) loads in the browser.
  const cookie = c.req.header("cookie");
  const authorization = c.req.header("authorization");
  const { answered } =
    cookie || authorization
      ? await loadWidgetsWithin(
          { cookie, authorization, locale, signal: c.req.raw.signal, requestId: c.req.header("x-request-id") },
          shown.map(widgetRequestOf),
          { budgetMs: DASHBOARD_WIDGET_BUDGET_MS },
        )
      : { answered: {} };

  return () => (
    <Layout c={c} title={t.title} fullWidth ui="v2" surface={false}>
      <DashboardHome
        greeting={greeting}
        timeZone={timeZone}
        today={today}
        apps={availableApps}
        legalLinks={legalLinks}
        shortcuts={shortcuts}
        catalog={catalog}
        board={shown}
        kept={kept}
        followsDefault={board === null}
        answered={answered}
      />
    </Layout>
  );
});
