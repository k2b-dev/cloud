import type { DateContext } from "@k2b/stdlib";
import { AppWorkspace, appWorkspaceLayoutStyle, keyboardPlatform, LocaleProvider, NoticeCard, PageTrailProvider } from "@k2b/ui";
import { WorkspaceLayout } from "@k2b/ui/v2";
import type { JSX } from "solid-js/jsx-runtime";
import {
  appWorkspaceCookieName,
  readAppWorkspaceLayoutCookie,
  readSearchListWidthCookie,
  resolveAppWorkspaceLayoutForSidebar,
} from "../_internal/app-workspace-state";
import { readPanelCookie } from "../_internal/panel-cookie";
import { readShellFocusCookie } from "../_internal/shell-focus";
import { resolveNavMatch } from "../contracts/app"; // ==========================
import { type CloudResourceRef, CloudResourceRefSchema } from "../contracts/capabilities";
import { MAINTENANCE_BYPASS_HEADER } from "../contracts/maintenance-signals";
import { PanelOpenSchema, PanelPageContextSchema } from "../contracts/panel-context";
import { isPwaShellAvailable } from "../contracts/pwa";
import { defaultRailPreferences } from "../contracts/rail-preferences";
import { defaultScreenPreferences } from "../contracts/screen-preferences";
import { hasRole, type User } from "../contracts/shared";
import { isAppSessionActor } from "../server/actor";
import { getLocale } from "../server/locale";
import { getDateConfig } from "../server/time";
import { readSharedWorkstationMark } from "../services/session/shared-workstation";
import { createLoginRedirectUrl, dates, resolveHomePath } from "../shared";
import { publicCloudOrigin } from "../shared/app-url";
import { readThemePreferenceFromCookieHeader } from "../shared/theme";
import AnnouncementBanners from "./AnnouncementBanners";
import { appAppearanceStyle, resolveCurrentApp } from "./app-appearance";
import { declaredIconColor } from "./app-icon-style";
import { resolveRuntimeRoute, visibleNavigationApps, visiblePanelProviders } from "./app-navigation";
import LayoutFooter from "./LayoutFooter";
import LayoutHeader from "./LayoutHeader";
import LayoutRail, { type LayoutAppLink } from "./LayoutRail";
import type { LayoutContext } from "./layout-context";
import type { LayoutBreadcrumb } from "./layout-runtime";
import PageTrailRow from "./PageTrailRow";
import PanelSlot from "./PanelSlot";
import PrivacyCountdown from "./PrivacyCountdown";
import { getPageSwap, pageSwapSignature } from "./page-swap";
import { derivePageTrail } from "./page-trail";
import { platformMessages } from "./platform-messages";
import { sortRailApps } from "./rail-navigation";
import { requestPath } from "./request-path";
import { getDisplayRuntimeContext, getLocalizedRuntimeContext, type RuntimeContext } from "./runtime";
import ShellRuntime from "./ShellRuntime.island";
import { type ShellContentState, ShellContentStateContext } from "./shell-content-state";
import { type ShellData, ShellDataProvider, ShellDataScript } from "./shell-data";
import { requireShellData } from "./shell-preload";
import WorkspaceFrame from "./WorkspaceFrame.island";

// Types
type Breadcrumb = LayoutBreadcrumb;
type LayoutProps = {
  children: JSX.Element;
  c: LayoutContext;
  title?: string | Breadcrumb[];
  /** The place and committed details, most specific first. An empty list suppresses page inference. */
  context?: { scope?: CloudResourceRef; open?: readonly CloudResourceRef[] } | false;
  fullPage?: boolean /** Keep the shell viewport-bound and suppress its footer. */;
  fullWidth?: boolean /** Delegate scrolling and clipping to the page's work surface. */;
  /**
   * `false`: the page's content stands on the page background itself, without the content card (on the phone the card
   * under the title row); for a page of tiles that are cards of their own, such as the start page. Pair it with
   * `Workspace plain` on a v2 page.
   */
  surface?: false;
  /** Hide the panel slot on this page (sign-in, print, presentation, public pages). */
  panel?: false;
  focusMode?: boolean /** Render only the app canvas and content for dedicated editors or pop-out windows. */;
  flushCanvas?: boolean /** Remove app-canvas spacing for edge-to-edge focus surfaces such as pop-out windows. */;
  /** Final localized app-specific export or printing guidance, shown when no data-print-region exists. */
  printHint?: string;
  workspaceSidebarCollapsible?: boolean /** Resolve persisted sidebar geometry for the page's sidebar policy during SSR. */;
  /**
   * What the header names on phones: the current app (default) or this page's own title, falling back to the Cloud's
   * name. For pages an app hosts for someone else, such as a Code page, whose app name would be an internal detail.
   */
  headTitle?: "app" | "page";
  /**
   * The page's content is built with `@k2b/ui/v2` (provisional): the content area becomes the v2 scope, in the app's
   * colour. The shell around it stays v1.
   */
  ui?: "v2";
}; // ==========================
// Helpers
function buildNavLinks(
  apps: RuntimeContext["apps"],
  user: User | undefined,
  locale: string,
): { primary: LayoutAppLink[]; more: LayoutAppLink[] } {
  const t = platformMessages.resolve([locale]).t;
  const links = visibleNavigationApps(apps, user).map((app) => ({
    section: app.nav.section,
    link: {
      iconClass: app.icon,
      defaultVisible: app.nav.section === "primary",
      id: app.id,
      label: app.name,
      href: app.nav.href,
      match: resolveNavMatch(app) ?? app.nav.href.split("?")[0] ?? app.nav.href,
      description: app.description,
      accent: app.appearance?.accent,
      iconColor: declaredIconColor(app.appearance),
      badge: app.nav.badge,
    } satisfies LayoutAppLink,
  }));
  const primary = links.filter((entry) => entry.section === "primary").map((entry) => entry.link);
  const more = links.filter((entry) => entry.section === "more").map((entry) => entry.link);
  if (user && hasRole(user, "admin")) {
    more.push({
      id: "admin",
      defaultVisible: false,
      iconClass: "ti ti-settings",
      label: t.admin,
      href: "/admin",
      match: "/admin",
      description: t.platformAdministration,
      accent: undefined,
      iconColor: undefined,
      badge: undefined,
    });
  }
  return { primary, more };
} // ==========================
// Warning Components
const WARN_DAYS = 14;
function ProfileWarnings({ user, locale }: { user: User; locale: string }) {
  const t = platformMessages.resolve([locale]).t;
  if (user.profile === "guest") return null;
  const missing: string[] = [];
  if (!user.displayName) missing.push(t.displayName);
  if (!user.givenname) missing.push(t.firstName);
  if (!user.sn) missing.push(t.lastName);
  if (missing.length === 0) return null;
  return (
    <a href="/me" class="block shrink-0 no-underline">
      <NoticeCard tone="warning">{t.profileIncomplete({ fields: missing.join(", ") })}</NoticeCard>
    </a>
  );
}
function ExpiryWarnings({ user, dateConfig, locale }: { user: User; dateConfig: DateContext; locale: string }) {
  const t = platformMessages.resolve([locale]).t;
  const now = Date.now();
  const warnThreshold = now + WARN_DAYS * 24 * 60 * 60 * 1000;
  const warnings: { message: string; expired: boolean }[] = [];
  if (user.accountExpires) {
    // the last day of an account is a day in UTC, so no time zone of the reader moves it
    const date = dates.formatDate(user.accountExpires, { locale });
    const expires = new Date(user.accountExpires).getTime();
    if (expires < now) warnings.push({ message: t.accountExpired, expired: true });
    else if (expires < warnThreshold)
      warnings.push({
        message: user.profile === "guest" ? t.guestAccountExpires({ date }) : t.accountExpires({ date }),
        expired: false,
      });
  }
  if (user.ipa?.passwordExpires) {
    const expires = new Date(user.ipa.passwordExpires).getTime();
    if (expires < now) warnings.push({ message: t.passwordExpired, expired: true });
    else if (expires < warnThreshold)
      warnings.push({
        message: t.passwordExpires({ date: dates.formatDate(user.ipa.passwordExpires, dateConfig) }),
        expired: false,
      });
  }
  if (warnings.length === 0) return null;
  return (
    <div class="flex shrink-0 flex-col gap-1">
      {" "}
      {warnings.map((w) => (
        <NoticeCard tone={w.expired ? "danger" : "warning"}>{w.message}</NoticeCard>
      ))}{" "}
    </div>
  );
} // ==========================
// Sub-Components
// ==========================
// Main Layout
// `children` stays on `props` so the getter runs inside the provider subtree
// below; eager destructuring would render children before `LocaleProvider`
// (and the workspace layout provider) exist.
export default function Layout(props: LayoutProps) {
  // the shell's data (rail, announcements, panel consent, screen) is read for a page that shows it, here
  requireShellData(props.c);
  const { c, title, fullPage, fullWidth, focusMode, flushCanvas, workspaceSidebarCollapsible } = props;
  const runtime = getLocalizedRuntimeContext(c);
  const cookie = c.req.raw.headers.get("Cookie") ?? "";
  const theme = readThemePreferenceFromCookieHeader(cookie);
  // One request-scoped locale drives <html lang>, the LocaleProvider below,
  // and date formatting. The SSR seam and this component both resolve through
  // the same canonical getLocale(c), so pages cannot diverge the three seams.
  const dateConfig = getDateConfig(c);
  const lang = getLocale(c);
  const t = platformMessages.resolve([lang]).t;
  const user = c.get("user");
  const displayIds = new Set(getDisplayRuntimeContext(c).apps.map((app) => app.id));
  const displayApps = runtime.apps.filter((app) => displayIds.has(app.id));
  const providers = user && props.panel !== false ? visiblePanelProviders(displayApps, user, lang) : [];
  const panelState = readPanelCookie(
    providers.length ? cookie : undefined,
    providers.map((provider) => provider.id),
  );
  const pathname = new URL(c.req.raw.url).pathname;
  const currentRoute = resolveRuntimeRoute(runtime.apps, pathname);
  const currentApp = resolveCurrentApp(runtime.apps, pathname);
  // the result list's width the person dragged in the global search, which opens at it from its first frame
  const searchListWidth = readSearchListWidthCookie(cookie);
  const workspaceLayout = resolveAppWorkspaceLayoutForSidebar(
    readAppWorkspaceLayoutCookie(cookie, currentApp?.id),
    workspaceSidebarCollapsible,
  );
  // A v2 page's Workspace renders on the server with the sidebar as the person left it; one frame entry attaches it.
  const pageContent = () =>
    props.ui === "v2" ? (
      <WorkspaceLayout
        sidebarCollapsed={workspaceLayout?.sidebarCollapsed}
        sidebarCookie={currentApp && appWorkspaceCookieName(currentApp.id)}
        navigation=".layout-header-title-menu, .cloud-launchpad-news button"
      >
        {props.children}
        <WorkspaceFrame />
      </WorkspaceLayout>
    ) : (
      props.children
    );
  const { primary: primaryApps, more: moreApps } = buildNavLinks(displayApps, user, lang);
  const allApps = sortRailApps([...primaryApps, ...moreApps], lang);
  const visibleAppIds = new Set(allApps.map((app) => app.id));
  const searchLinks = Object.fromEntries(
    displayApps.flatMap((app) => (visibleAppIds.has(app.id) && app.searchLinks?.length ? [[app.id, app.searchLinks] as const] : [])),
  );
  const swapRegistration = getPageSwap(c);
  const swapBuild = swapRegistration?.build;
  // The app's opted-in path when it named one, otherwise its route prefix: links within it swap.
  const swapScope = swapRegistration?.scope ?? currentRoute?.prefix;
  const swap = swapBuild !== undefined && !focusMode && !!swapScope;
  // A more specific prefix can belong to a separate app (for example below Core's /admin).
  // Keep the first press native there, before a speculative request can cross the boundary.
  const excluded = swap
    ? runtime.apps
        .flatMap((app) =>
          app.id === currentApp?.id ? [] : app.routes.filter((path) => path.startsWith(swapScope === "/" ? "/" : `${swapScope}/`)),
        )
        .sort()
        .join(" ")
    : "";
  const settings = c.get("settings");
  const announcements = c.get("announcements");
  const appName = settings?.app?.name || "Cloud";
  // Aggregate legalLinks from every running app (last-wins on duplicate href).
  const legalLinks = (() => {
    const seen = new Map<string, { label: string; href: string; icon?: string }>();
    if (user) seen.set("/me", { label: t.profile, href: "/me", icon: "ti ti-user-circle" });
    for (const app of runtime.apps) {
      for (const link of app.legalLinks ?? []) seen.set(link.href, { ...link });
    }
    return [...seen.values()];
  })();
  const page = c.get("page");
  const pageTitle = typeof title === "string" ? title : (title?.at(-1)?.title ?? appName);
  if (!page.title) page.title = pageTitle;
  page.appAccent = currentApp?.appearance?.accent;
  page.appPrimary = currentApp?.appearance?.primary;
  // A swap keeps the body. An arriving v2 column and its overlays need both theme colours even on a classic first visit.
  page.appUi = props.ui ?? (swap ? "swap" : undefined);
  const breadcrumbs: Breadcrumb[] = !title ? [{ title: appName }] : typeof title === "string" ? [{ title }] : title;
  // The way up is derived from the title array by one rule (see `derivePageTrail`). Anonymous pages keep their
  // header breadcrumbs, and focus surfaces such as pop-out editors have no way up; both show the title alone. The
  // canvas carries this for `layout.update()`.
  const titleOnly = !user || focusMode;
  const pageTrail = titleOnly
    ? { title: pageTitle, ancestors: [] }
    : derivePageTrail(title ?? appName, currentRoute?.prefix, appName, `${pathname}${new URL(c.req.raw.url).search}`);
  const showRail = !!user;
  // The app bar and the app's navigation hidden with Cmd/Ctrl+\ or the sidebar buttons; phones ignore it in CSS.
  const shellFocus = showRail && readShellFocusCookie(cookie);
  // The profile menu offers the mobile app only while the installation runs it.
  const appHref = user && isPwaShellAvailable(displayApps) ? "/me/security" : undefined;
  const privacyTimerSeconds = (c.get("page").screen ?? defaultScreenPreferences()).privacyTimerSeconds;
  // Browser sessions only: the mobile app's phone is never a shared workstation.
  const browserSession = !!user && !isAppSessionActor(c.get("actor"));
  const sharedWorkstation = browserSession && readSharedWorkstationMark(c.req.raw.headers);
  const sessionIdle = browserSession ? c.get("sessionIdle") : undefined;
  const proof = browserSession ? c.get("credentialProof") : undefined;
  const signedInBrowser =
    user && proof?.kind === "session" ? { userId: user.id, sid: proof.sid, ...(sessionIdle ? { idle: sessionIdle } : {}) } : undefined;
  // The gateway let this request past the maintenance wall with an admin bypass link; administrators may end it.
  const maintenanceBypass = c.req.raw.headers.get(MAINTENANCE_BYPASS_HEADER) === "1";
  const canEndMaintenance = !!user && hasRole(user, "admin");
  const maintenance =
    maintenanceBypass || canEndMaintenance
      ? { ...(maintenanceBypass ? { bypass: true as const } : {}), ...(canEndMaintenance ? { canEnd: true as const } : {}) }
      : undefined;
  const profileName = user?.displayName || user?.uid || "?";
  const profileAvatarSrc =
    user?.avatarHash && user.id
      ? `/api/accounts/users/${encodeURIComponent(user.id)}/avatar?rev=${encodeURIComponent(user.avatarHash)}`
      : undefined;
  // From md, `main` is the page scroller of regular pages. Its stable gutter
  // keeps short and long pages at the same width where scrollbars take space.
  const mainLayoutClass = fullPage || fullWidth ? "flex flex-col" : "lg:overflow-auto lg:[scrollbar-gutter:stable]";
  const canvasStyle =
    [
      appAppearanceStyle(currentApp?.appearance),
      appWorkspaceLayoutStyle(workspaceLayout),
      panelState.widthRem !== undefined ? `--cloud-panel-width-set:${panelState.widthRem}rem` : "",
      focusMode && flushCanvas ? "padding:0" : "",
    ]
      .filter(Boolean)
      .join(";") || undefined;
  const appLabel = currentApp?.name ?? (pathname.startsWith("/admin") ? t.admin : undefined);
  const scope = props.context && CloudResourceRefSchema.safeParse(props.context.scope);
  const inferred = page.openResource;
  const place = scope && scope.success ? scope.data : undefined;
  const details =
    props.context === false
      ? undefined
      : (props.context?.open ?? (inferred && (place?.type !== inferred.type || place?.id !== inferred.id) ? [inferred] : undefined));
  const open = details?.length && currentApp ? PanelOpenSchema.safeParse(details).data : undefined;
  const pageContext =
    (providers.length &&
      props.context !== false &&
      PanelPageContextSchema.safeParse({
        v: 1,
        seq: 0,
        pageId: crypto.randomUUID(),
        app: currentApp?.id,
        ...(place ? { scope: place } : {}),
        ...(open?.every((ref) => ref.type.startsWith(currentApp?.id + ".")) ? { open } : {}),
      }).data) ||
    null;
  const panel: ShellData["panel"] = providers.length
    ? { providers, provider: panelState.provider ?? providers[0]?.id, context: pageContext, consent: c.get("panelConsent") }
    : undefined;
  const cloudOrigin = settings?.app?.url ? publicCloudOrigin(settings.app.url) : undefined;
  const shellData: ShellData = {
    ...(cloudOrigin ? { cloudOrigin } : {}),
    ...(panel ? { panel } : {}),
    platform: keyboardPlatform(c.req.raw.headers.get("User-Agent") ?? ""),
    apps: allApps,
    ...(user
      ? {
          rail: c.get("railPreferences") ?? defaultRailPreferences(),
          privacyTimerSeconds,
          home: resolveHomePath(settings?.app?.home_path),
          profile: {
            userId: user.id,
            name: profileName,
            avatarSrc: profileAvatarSrc,
            appHref,
            ...(sharedWorkstation ? { sharedWorkstation: true as const } : {}),
          },
        }
      : {}),
    legalLinks,
    theme,
    accent: currentApp?.appearance?.accent,
    ...(currentApp?.appearance ? { appearance: currentApp.appearance } : {}),
    searchLinks,
    appId: currentApp?.id,
  };
  // What the kept shell shows outside the column: when any of it differs, the next page loads as a document.
  const signature = swap
    ? pageSwapSignature({
        app: currentApp?.id,
        kind: user ? "app" : "anonymous",
        user: user?.id ?? null,
        appSession: isAppSessionActor(c.get("actor")),
        session: signedInBrowser?.sid ?? null,
        locale: lang,
        theme: c.get("page").theme,
        build: swapBuild,
        shell: {
          // The document's <html> theme and the profile menu keep this preference.
          themePreference: theme,
          // The body and canvas keep the app's colours. The column owns its UI scope.
          appearance: currentApp?.appearance,
          providers,
          apps: allApps,
          legalLinks,
          searchLinks,
          cloudOrigin: shellData.cloudOrigin,
          home: shellData.home,
          profile: shellData.profile,
          announcements: user ? (announcements?.latestAnnouncementVersion ?? null) : null,
        },
      })
    : undefined;
  if (focusMode) {
    const focusContent: ShellContentState = { workspaceNavigation: false, ownTitle: false, pageMenu: false };
    return (
      <LocaleProvider locale={lang}>
        <div
          class="cloud-app-canvas relative flex h-dvh w-full overflow-hidden"
          style={canvasStyle}
          data-panel-transient=""
          data-app-id={currentApp?.id}
          data-app-base={currentRoute?.prefix}
          data-page-trail-title-only=""
          data-layout-full-page="true"
          data-workspace-sidebar-collapsed={workspaceLayout?.sidebarCollapsed ? "true" : undefined}
        >
          <ShellRuntime
            renderedTimeZone={dateConfig.timeZone}
            {...(currentApp?.access ? { appAccess: { id: currentApp.id, routes: currentApp.routes } } : {})}
            pageTrail
            panel={panel ? true : undefined}
            privacy={user ? { timerSeconds: privacyTimerSeconds, name: appName } : undefined}
            browserSession={signedInBrowser}
            {...(maintenance ? { maintenance } : {})}
          />
          {/* Without an app bar, the privacy screen's countdown floats at the bottom start corner. */}
          {user && (
            <div class="cloud-privacy-float">
              <PrivacyCountdown timerSeconds={privacyTimerSeconds} />
            </div>
          )}
          <PageTrailProvider trail={pageTrail} onOwnTitle={() => (focusContent.ownTitle = true)}>
            {(() => {
              // As in the full shell: the page renders first, so its area can say whether it shows its own title.
              const page = (
                <ShellContentStateContext.Provider value={focusContent}>
                  <AppWorkspace.LayoutStateProvider state={workspaceLayout}>{pageContent()}</AppWorkspace.LayoutStateProvider>
                </ShellContentStateContext.Provider>
              );
              return (
                <main
                  class={`min-h-0 min-w-0 flex-1${props.ui === "v2" ? " k2-ui" : ""}`}
                  data-cloud-app-area=""
                  data-k2b-title-host=""
                  data-k2b-own-title={focusContent.ownTitle ? "" : undefined}
                >
                  {page}
                </main>
              );
            })()}
          </PageTrailProvider>
          {/* Focus pages keep the request's profile and canonical origin available to their islands. */}
          <ShellDataProvider
            data={{
              cloudOrigin,
              panel,
              platform: shellData.platform,
              theme,
              apps: [],
              legalLinks: [],
              searchLinks: {},
              ...(user ? { privacyTimerSeconds, profile: shellData.profile } : {}),
            }}
          >
            {panel && <PanelSlot panel={panel} state={{ ...panelState, open: false }} platform={shellData.platform} />}
          </ShellDataProvider>
          <div data-print-fallback="">
            <p>{t.printFallbackTitle}</p>
            <p>{props.printHint ?? t.printFallbackHint}</p>
          </div>
        </div>
      </LocaleProvider>
    );
  }
  // The canvas takes the window's visible height. `vh` follows the large
  // viewport, which is taller than the window while a browser shows its
  // toolbar, and would let a viewport-bound page scroll by that difference.
  return (
    <LocaleProvider locale={lang}>
      <div
        class={`cloud-app-canvas relative flex w-full ${fullPage && !swap ? "h-dvh overflow-hidden" : "min-h-dvh lg:h-dvh lg:overflow-hidden"}`}
        style={canvasStyle}
        data-nav-shell={signature}
        data-nav-transition={swap ? "none" : undefined}
        data-nav-scope={swap ? swapScope : undefined}
        data-nav-exclude={excluded || undefined}
        data-nav-attributes={swap ? "data-layout-full-page data-workspace-sidebar-collapsed" : undefined}
        data-panel={panelState.open ? "open" : undefined}
        data-app-id={currentApp?.id}
        data-app-base={currentRoute?.prefix}
        data-page-trail-title-only={titleOnly ? "" : undefined}
        data-layout-full-page={fullPage ? "true" : undefined}
        data-layout-plain={props.surface === false ? "" : undefined}
        data-layout-authenticated={showRail ? "true" : undefined}
        data-shell-focus={shellFocus ? "true" : undefined}
        data-workspace-sidebar-collapsed={workspaceLayout?.sidebarCollapsed ? "true" : undefined}
        data-layout-header=""
      >
        <ShellRuntime
          renderedTimeZone={dateConfig.timeZone}
          {...(currentApp?.access ? { appAccess: { id: currentApp.id, routes: currentApp.routes } } : {})}
          panel={panel ? true : undefined}
          workspace={{ appId: currentApp?.id }}
          pageTrail
          focus={showRail}
          commands={{ searchResources: !!user, ...(searchListWidth ? { listWidth: searchListWidth } : {}) }}
          push={!!user}
          announcements={
            user && announcements?.announcements.length
              ? { entries: announcements.announcements, latestVersion: announcements.latestAnnouncementVersion }
              : undefined
          }
          banners={user && (swap || announcements?.banners.length) ? true : undefined}
          privacy={user ? { timerSeconds: privacyTimerSeconds, name: appName } : undefined}
          browserSession={signedInBrowser}
          {...(maintenance ? { maintenance } : {})}
        />
        <ShellDataProvider data={shellData} skipScript={swap}>
          {showRail && <LayoutRail currentPath={requestPath(c)} panelOpen={panel ? panelState.open : undefined} name={appName} />}
          {showRail && <div class="cloud-shell-reveal" data-cloud-shell-reveal="" aria-hidden="true" />}
          {(() => {
            // The page renders before the shell's element, so its attributes can say what the page holds. The parts
            // render in their document order, so their ids stay as they were.
            const content: ShellContentState = { workspaceNavigation: false, ownTitle: false, pageMenu: false };
            const script = swap && <ShellDataScript data={shellData} />;
            // the notices above the page stand in one landmark of their own, so no content is outside one
            const notices = [
              user && announcements && <AnnouncementBanners banners={announcements.banners} />,
              user && <ProfileWarnings user={user} locale={lang} />,
              user && <ExpiryWarnings user={user} dateConfig={dateConfig} locale={lang} />,
            ].filter(Boolean);
            const header = [
              <LayoutHeader
                panelOpen={panel ? panelState.open : undefined}
                authenticated={showRail}
                pageSearch={props.ui === "v2"}
                title={props.headTitle === "page" ? breadcrumbs.at(-1)?.title : (appLabel ?? breadcrumbs.at(-1)?.title)}
                namesPage={props.headTitle === "page"}
                // a signed-in v2 page with a page above it: the phone bar names that page as its way up ("‹ Rechnungen")
                up={props.ui === "v2" && showRail ? (pageTrail.ancestors.at(-1) ?? null) : undefined}
                launchpad={!!(user || appLabel)}
                breadcrumbs={user ? undefined : breadcrumbs}
                loginHref={user ? undefined : createLoginRedirectUrl(c.req.raw.url)}
              />,
              notices.length > 0 && (
                <section class="flex shrink-0 flex-col" aria-label={t.shellNotices}>
                  {notices}
                </section>
              ),
            ].filter(Boolean);
            const page = (
              <ShellContentStateContext.Provider value={content}>
                <PageTrailProvider trail={pageTrail} onOwnTitle={() => (content.ownTitle = true)}>
                  <PageTrailRow trail={pageTrail} />
                  {(() => {
                    // the page renders before its element, so the element can say what the page holds (its menu)
                    const body = (
                      <AppWorkspace.LayoutStateProvider state={workspaceLayout}>{pageContent()}</AppWorkspace.LayoutStateProvider>
                    );
                    return (
                      <main
                        // A v2 page's content is the v2 scope; its app colours sit on the body (see `page.appUi`).
                        class={`layout-content-main min-h-0 min-w-0 flex-1 ${mainLayoutClass}${props.ui === "v2" ? " k2-ui" : ""}`}
                        data-scroll-preserve={swap ? "cloud-main" : undefined}
                        data-scroll-page={swap ? "" : undefined}
                        // the phone bar's search opens the search of a v2 page's head, which then leaves that head
                        data-k2-host-search={props.ui === "v2" && showRail ? "" : undefined}
                        data-k2-host-navigation={props.ui === "v2" && showRail ? "" : undefined}
                        // the phone bar repeats the page's menu "…" beside its search; the head's twin (`Menu hosted`) leaves
                        data-k2-host-menu={content.pageMenu && showRail ? "" : undefined}
                      >
                        {body}
                      </main>
                    );
                  })()}
                </PageTrailProvider>
              </ShellContentStateContext.Provider>
            );
            return (
              <div
                class="layout-shell-content flex min-h-0 min-w-0 flex-1 flex-col"
                data-cloud-app-area=""
                data-nav-root={swap ? "" : undefined}
                data-k2b-title-host=""
                data-k2b-own-title={content.ownTitle ? "" : undefined}
                data-workspace-navigation={content.workspaceNavigation ? "" : undefined}
                // the phone bar shows the page's menu "…" beside its search
                data-page-menu={content.pageMenu && showRail ? "" : undefined}
              >
                {script}
                {header}
                {page}
                {!fullPage && !showRail && <LayoutFooter appName={settings?.app?.copyright || appName} legalLinks={legalLinks} />}
                {swap && (
                  <div data-print-fallback="">
                    <p>{t.printFallbackTitle}</p>
                    <p>{props.printHint ?? t.printFallbackHint}</p>
                  </div>
                )}
              </div>
            );
          })()}
          {panel && <PanelSlot panel={panel} state={panelState} platform={shellData.platform} />}
        </ShellDataProvider>
        {!swap && (
          <div data-print-fallback="">
            <p>{t.printFallbackTitle}</p>
            <p>{props.printHint ?? t.printFallbackHint}</p>
          </div>
        )}
      </div>
    </LocaleProvider>
  );
}
