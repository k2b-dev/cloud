import { LocaleProvider, MobileShell, TabBar, type TabBarItem } from "@k2b/ui";
import type { JSX } from "solid-js";
import { buildMetadata } from "../_internal/build-metadata";
import { registeredPwaBuilds } from "../_internal/runtime-watcher";
import { PWA_COOKIES, PWA_LIMITS, PWA_SCOPE } from "../contracts/pwa";
import { pwaBuild } from "../contracts/pwa-builds";
import { getLocale } from "../server/locale";
import { getTimeZone } from "../server/time";
import { visiblePwaParts } from "./app-navigation";
import type { LayoutContext } from "./layout-context";
import PwaPartCount from "./PwaPartCount.island";
import PwaRuntime from "./PwaRuntime.island";
import { pwaMessages } from "./pwa-messages";
import { getDisplayRuntimeContext } from "./runtime";
import TimezoneCookie from "./TimezoneCookie.island";

/** Parts with their own tab; Start lists every part and doubles as "More". */
const TAB_PARTS = 3;

export type PwaLayoutProps = {
  /** The request context; the layout also sets the page's framing and referrer headers. */
  c: LayoutContext & { header(name: string, value: string): void };
  /** Header heading and document title. */
  title: string;
  /** The heading beside the sidebar from 64rem, which already names the installation; `title` by default. */
  sidebarTitle?: string;
  /**
   * Up-navigation inside the part, for example from a detail back to its list. `withSidebar: false` hides it beside
   * the sidebar, which already leads there.
   */
  back?: { href: string; label: string; withSidebar?: boolean };
  /** At most two icon buttons at the header end. */
  actions?: JSX.Element;
  /**
   * The page brings its own heads and scroll areas, such as `AppWorkspace.Main` levels; the frame keeps only its
   * navigation. `title` still names the document.
   */
  bare?: boolean;
  /**
   * The page opens as a screen of its own below 64rem, such as one chat with its composer at the bottom edge: the tab
   * bar steps aside. A part that changes this in place calls `MobileShell.setScreen` from `@k2b/ui`.
   */
  screen?: boolean;
  children: JSX.Element;
};

/**
 * The frame of every page in the installable mobile app (preview): the app's document head, a phone shell with a
 * tab bar of Start and the first parts, from 64rem a sidebar with Start, every part and Settings instead, and the
 * browser runtime (service worker, offline notice, session keepalive). Pages render it below `/pwa/` with
 * `ssr.pwaAccess`.
 */
export default function PwaLayout(props: PwaLayoutProps) {
  const { c } = props;
  const locale = getLocale(c);
  const t = pwaMessages.resolve([locale]).t;
  const user = c.get("user");
  const cloud = c.get("settings")?.app?.name || "Cloud";
  const page = c.get("page");
  page.title = props.title;
  page.pwa = { name: cloud };
  // No app page may be framed, and none leaks its address to another site.
  c.header("Referrer-Policy", "no-referrer");
  c.header("Content-Security-Policy", "frame-ancestors 'none'");

  const parts = visiblePwaParts(getDisplayRuntimeContext(c).apps, user, locale);
  const path = new URL(c.req.raw.url).pathname;
  const owner = page.pwaOwner;
  const ownBuild = pwaBuild(buildMetadata);
  const coreBuild = registeredPwaBuilds().core;
  const builds = { ...(owner && ownBuild ? { [owner]: ownBuild } : {}), ...(coreBuild ? { core: coreBuild } : {}) };
  // A part's badge calls for attention in the sidebar and on its tab; without one, its summary's count stays quiet in
  // the sidebar. One watcher reads every route of the page.
  const countRoutes = [...new Set(parts.flatMap((part) => [part.pwa.badge, part.pwa.summary].filter((path) => path !== undefined)))];
  const badge = (part: (typeof parts)[number]) =>
    part.pwa.badge ? <PwaPartCount endpoint={part.pwa.badge} endpoints={countRoutes} attention /> : undefined;
  const tabs = parts.slice(0, TAB_PARTS);
  const currentTab = tabs.find((part) => path === part.pwa.href || path.startsWith(`${part.pwa.href}/`));
  // Start is titled with the installation's name; a part's first page carries the part's name.
  const items: TabBarItem[] = [
    { id: "start", label: t.start, title: cloud, icon: "ti ti-home", href: PWA_SCOPE, current: !currentTab },
    ...tabs.map((part) => ({
      id: part.id,
      label: part.name,
      icon: part.icon,
      href: part.pwa.href,
      current: part === currentTab,
      badge: badge(part),
    })),
  ];
  // The sidebar names the installation itself, so Start is titled Start there; Settings is a destination of its own.
  const settingsHref = `${PWA_SCOPE}settings`;
  const currentPart = parts.find((part) => path === part.pwa.href || path.startsWith(`${part.pwa.href}/`));
  // A part takes its app colour for selection and accents, as an app does on the web; Start and Settings keep Cloud's.
  page.appAccent = currentPart?.appearance?.accent;
  page.appPrimary = currentPart?.appearance?.primary;
  const sidebar = (
    <MobileShell.Sidebar
      label={t.tabs}
      title={cloud}
      logo="/branding/logo"
      items={[{ id: "start", label: t.start, icon: "ti ti-home", href: PWA_SCOPE, current: path === PWA_SCOPE }]}
      sections={[
        {
          title: t.apps,
          items: parts.map((part) => ({
            id: part.id,
            label: part.name,
            icon: part.icon,
            href: part.pwa.href,
            current: part === currentPart,
            badge: badge(part),
            count: part.pwa.summary ? <PwaPartCount endpoint={part.pwa.summary} endpoints={countRoutes} /> : undefined,
          })),
        },
      ]}
      footer={[{ id: "settings", label: t.settings, icon: "ti ti-settings", href: settingsHref, current: path === settingsHref }]}
    />
  );

  return (
    <LocaleProvider locale={locale}>
      {/* Pages without a person show no times. Their pairing link lives only in memory, and a reload would lose it. */}
      <TimezoneCookie reload={!!user} renderedTimeZone={getTimeZone(c)} />
      <MobileShell
        header={<MobileShell.Header title={props.title} sidebarTitle={props.sidebarTitle} back={props.back} actions={props.actions} />}
        scroll={!props.bare}
        screen={props.screen}
        footer={user && parts.length > 0 ? <TabBar label={t.tabs} items={items} /> : undefined}
        sidebar={user ? sidebar : undefined}
      >
        {props.children}
      </MobileShell>
      <PwaRuntime
        keepalive={!!user}
        accountId={user?.id}
        builds={builds}
        cloud={cloud}
        rememberAddress={page.pwaAddress ? { cookie: PWA_COOKIES.lastAddress, maxAge: PWA_LIMITS.idleDays * 86_400 } : undefined}
      />
    </LocaleProvider>
  );
}
