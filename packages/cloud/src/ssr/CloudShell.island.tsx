import { type PageTrailLink, useLocale, usePageTrail } from "@k2b/ui";
import { createEffect, createSignal, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { anyAppBadge } from "./app-badges";
import { AppLaunchpadButton, setAppLaunchpadContext } from "./app-launchpad";
import GlobalSearchTrigger from "./GlobalSearchTrigger";
import LayoutBreadcrumbs from "./LayoutBreadcrumbs";
import LayoutPreferences from "./LayoutPreferences";
import type { LayoutBreadcrumb } from "./layout-runtime";
import PageMenuButton from "./PageMenuButton";
import PanelTrigger from "./PanelTrigger";
import PrivacyCountdown from "./PrivacyCountdown";
import ProfilePreferences from "./ProfilePreferences";
import { platformMessages } from "./platform-messages";
import RailApps from "./RailApps";
import { railMessages } from "./rail-messages";
import { useShellData } from "./shell-data";

type CloudShellProps =
  | { slot: "rail"; currentPath: string; panelOpen?: boolean }
  | {
      slot: "header";
      authenticated: boolean;
      pageSearch?: boolean;
      title?: string;
      /** A signed-in v2 page: the page above it in its trail (`null`: none), which the phone bar names as its way up. */
      up?: PageTrailLink | null;
      launchpad: boolean;
      breadcrumbs?: LayoutBreadcrumb[];
      panelOpen?: boolean;
    };

/**
 * The interactive part of the shell chrome. `LayoutRail` and `LayoutHeader`
 * own the frame and the plain links around it as server markup.
 */
export default function CloudShell(props: CloudShellProps) {
  return props.slot === "rail" ? (
    <RailNavigation currentPath={props.currentPath} panelOpen={props.panelOpen} />
  ) : (
    <HeaderControls {...props} />
  );
}

function RailNavigation(props: { currentPath: string; panelOpen?: boolean }) {
  const data = useShellData();
  const locale = useLocale();
  const t = () => platformMessages.resolve([locale()]).t;
  if (!data?.rail || !data.profile) return null;
  const profile = {
    userId: data.profile.userId,
    name: data.profile.name,
    theme: data.theme,
    ...(data.profile.appHref ? { appHref: data.profile.appHref } : {}),
  };
  createEffect(() => setAppLaunchpadContext(data.apps, data.legalLinks, profile));
  return (
    <nav class="layout-rail-navigation flex min-h-0 flex-1 flex-col items-center gap-1" aria-label={t().apps}>
      <RailApps apps={data.apps} settings={data.rail} currentPath={props.currentPath} appearance={data.appearance} />
      <AppLaunchpadButton profile={profile} apps={data.apps} legalLinks={data.legalLinks} variant="rail" label={t().openApps} />
      <div class="layout-rail-actions mt-auto shrink-0 flex flex-col items-center gap-1">
        <PrivacyCountdown timerSeconds={data.privacyTimerSeconds ?? 0} />
        <GlobalSearchTrigger variant="rail" />
        {(data.panel?.providers.length ?? 0) > 0 && <PanelTrigger open={props.panelOpen} />}
        <ProfilePreferences
          userId={data.profile.userId}
          appHref={data.profile.appHref}
          avatarSrc={data.profile.avatarSrc}
          initialTheme={data.theme}
          name={data.profile.name}
        />
      </div>
    </nav>
  );
}

/**
 * The header's title and controls, between the server-rendered Home and Sign in. Signed-out pages show the same
 * controls at every width; only the labels shorten. Their title needs the room from `md` and becomes the breadcrumbs
 * from `lg`; on a phone the page's own heading names the page.
 */
function HeaderControls(props: {
  authenticated: boolean;
  pageSearch?: boolean;
  title?: string;
  up?: PageTrailLink | null;
  launchpad: boolean;
  breadcrumbs?: LayoutBreadcrumb[];
  panelOpen?: boolean;
}) {
  const data = useShellData();
  const locale = useLocale();
  const t = () => platformMessages.resolve([locale()]).t;
  if (!data) return null;
  const news = () => anyAppBadge(data.apps);
  // A signed-in v2 page with a page above it names that page as its way up, in the title's place: "‹ Rechnungen". The
  // server knows it from the page's title array; in the browser the published trail follows `layout.update()`.
  const trail = props.up !== undefined && !isServer ? usePageTrail() : undefined;
  const up = () => (trail ? trail()?.ancestors.at(-1) : props.up) ?? undefined;
  // A bar that names the page (`headTitle="page"`) follows it when it changes in place; one that names the app stays.
  let bar: HTMLDivElement | undefined;
  const [namesPage, setNamesPage] = createSignal(false);
  onMount(() => setNamesPage(!!bar?.closest("[data-names-page]")));
  const title = () => (namesPage() ? trail?.()?.title : undefined) ?? props.title;
  return (
    <>
      <div ref={bar} class="ml-2 flex min-w-0 flex-1 items-center">
        {!props.authenticated && (
          <div class="min-w-0 items-center max-lg:hidden lg:flex">
            <LayoutBreadcrumbs breadcrumbs={props.breadcrumbs ?? []} />
          </div>
        )}
        <div
          class={
            props.authenticated ? "min-w-0 items-center max-lg:flex lg:hidden" : "min-w-0 items-center max-md:hidden md:flex lg:hidden"
          }
          // the title and its menu step back for the way up (global.css); both stay in the page
          data-header-up={props.authenticated && up() ? "" : undefined}
        >
          {/* only a signed-in v2 page has a way up here; every other page's markup stays as it was */}
          {props.up !== undefined ? (
            <Show when={props.authenticated && up()}>
              {(link) => (
                <a
                  class="layout-header-up"
                  href={link().href}
                  aria-label={t().backTo({ page: link().title })}
                  // the trail's runtime takes it: back to the page above as this tab left it
                  data-k2b-page-trail-link=""
                  data-k2b-page-trail-up=""
                >
                  <i class="ti ti-chevron-left" aria-hidden="true" />
                  <span class="truncate font-semibold">{link().title}</span>
                </a>
              )}
            </Show>
          ) : null}
          <span class="layout-header-title truncate font-semibold">{title()}</span>
          {props.launchpad && (
            <AppLaunchpadButton
              profile={
                data.profile
                  ? {
                      userId: data.profile.userId,
                      name: data.profile.name,
                      theme: data.theme,
                      ...(data.profile.appHref ? { appHref: data.profile.appHref } : {}),
                    }
                  : undefined
              }
              apps={data.apps}
              legalLinks={data.legalLinks}
              variant="title"
              label={title()}
              // a v2 page (`pageSearch`) hands its navigation to this bar on the phone (`data-k2-host-navigation`)
              hostsNavigation={props.authenticated && props.pageSearch}
            />
          )}
        </div>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <div class="flex items-center gap-1">
          {props.authenticated && <GlobalSearchTrigger variant="header" page={props.pageSearch} />}
          {/* the page's menu "…", shown where the page has one (`data-k2-host-menu`, from the server's first frame on) */}
          {/* a v2 page (`pageSearch`) may hand its head's "…" to this bar */}
          {props.authenticated && <PageMenuButton hostsMenu={props.pageSearch} />}
          {props.authenticated && !!data.panel?.providers.length && <PanelTrigger variant="header" open={props.panelOpen} />}
          {props.launchpad && (
            // Signed in, the header shows only where the rail is hidden; its apps' counts are then out of sight, so
            // one dot over the menu's corner says that something waits. Servers render no counts, so no dot either.
            <span class="cloud-launchpad-news" data-news={news() ? "" : undefined}>
              <AppLaunchpadButton
                profile={
                  data.profile
                    ? {
                        userId: data.profile.userId,
                        name: data.profile.name,
                        theme: data.theme,
                        ...(data.profile.appHref ? { appHref: data.profile.appHref } : {}),
                      }
                    : undefined
                }
                apps={data.apps}
                legalLinks={data.legalLinks}
                variant="header"
                label={news() ? `${t().openApps}, ${railMessages.resolve([locale()]).t.newInApps}` : t().openApps}
              />
              <span class="cloud-launchpad-dot" aria-hidden="true" />
            </span>
          )}
        </div>
        {!props.authenticated && <LayoutPreferences initialTheme={data.theme} />}
      </div>
    </>
  );
}
