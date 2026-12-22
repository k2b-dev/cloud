import { installPageSwap, swapPage } from "@k2b/ssr/nav";
import {
  followPageTrail,
  installAppWorkspaceController,
  installInputModeController,
  installPageTitleController,
  keyboardPlatform,
  useLocale,
} from "@k2b/ui";
import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { isServer } from "solid-js/web";
import { readAppWorkspaceLayoutCookie, writeAppWorkspaceLayoutCookie } from "../_internal/app-workspace-state";
import { installAppAccessRecovery } from "../browser/app-access-recovery";
import { registerContextAwareCommand } from "../browser/command-bridge";
import { attachCommandShortcuts } from "../browser/command-shortcuts";
import { type IdleState, type IdleWarning, installSharedWorkstation } from "../browser/idle-sign-out";
import { installMaintenanceNotice } from "../browser/maintenance-notice";
import { navigationSearchItems } from "../browser/navigation-search";
import { reportPageSwapFallbacks } from "../browser/page-swap-fallbacks";
import type { PanelRequest } from "../browser/panel";
import { installPrivacyScreen } from "../browser/privacy-screen";
import { onPrivacyTimer, requestPrivacyScreen } from "../browser/privacy-timer";
import { installRefreshNotice } from "../browser/refresh-notice";
import { importOnDemand } from "../browser/reload";
import { registerGlobalSearchHost } from "../browser/search-bridge";
import { attachShellFocusControls, readShellFocus, SHELL_FOCUS_CHANGE_EVENT, toggleShellFocus } from "../browser/shell-focus";
import { watchUserSignOut } from "../browser/user-storage";
import {
  ANNOUNCEMENTS_COOKIE,
  ANNOUNCEMENTS_COOKIE_MAX_AGE_SECONDS,
  mergeAnnouncementCookieState,
  parseAnnouncementCookieHeader,
  serializeAnnouncementCookieState,
} from "../contracts/announcement-cookie";
import type { AnnouncementDisplayEntry } from "../contracts/announcements";
import type { PrivacyTimerSeconds } from "../contracts/privacy-timer";
import { SESSION_GENERATION_COOKIE } from "../contracts/session-generation";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "../server/request-timeout";
import { createGlobalSearchHost } from "./global-search-host";
import { installPageTrailRuntime } from "./page-trail-runtime";
import { platformMessages } from "./platform-messages";
import { PRIVACY_SETTINGS_HREF, PRIVACY_SHORTCUT } from "./privacy-screen-constants";
import { privacyScreenMessages, privacyTimerPhrase } from "./privacy-screen-messages";
import { readShellData } from "./shell-data";
import { shellShortcuts } from "./shell-shortcuts";
import { syncTimezoneCookie } from "./timezone-cookie";

export type ShellRuntimeProps = {
  renderedTimeZone?: string;
  appAccess?: { id: string; routes: readonly string[] };
  /** This page has an authorized panel slot. */
  panel?: boolean;
  /** Layout pages outside focus mode: keep the current app's workspace layout in its cookie. */
  workspace?: { appId?: string };
  /** Layout pages: page titles, the way up (Alt+Up) and its per-tab memory. */
  pageTrail?: boolean;
  /** The global search: whether it searches resources, and the result list's width from `k2b-search-layout`. */
  commands?: { searchResources: boolean; listWidth?: number };
  /** Signed-in Layout pages: the sidebar buttons, Cmd/Ctrl+\ and the left-edge drag hide and show the app bar and the app's navigation. */
  focus?: boolean;
  /** Signed-in pages: refresh this browser's push endpoint. */
  push?: boolean;
  /** Announcements the person has not seen yet; a dialog shows them once. */
  announcements?: { entries: AnnouncementDisplayEntry[]; latestVersion: number };
  /** Banners rendered by Layout: their dismiss buttons record the dismissal. */
  banners?: boolean;
  /**
   * Signed-in Layout pages: the privacy screen with the person's timer, on computers with a mouse or touchpad. `name`
   * is the installation's name, which the tab shows while the privacy screen is on.
   */
  privacy?: { timerSeconds: PrivacyTimerSeconds; name: string };
  /** Signed-in browser sessions: with `idle` this browser is a shared workstation and signs out without input. */
  browserSession?: { userId: string; sid: string; idle?: IdleState };
  /**
   * Every page watches for maintenance and app restarts. `bypass`: the gateway let this page past the maintenance wall
   * with an admin bypass link. `canEnd`: the viewer is an administrator and may end a maintenance from the notice.
   */
  maintenance?: { bypass?: true; canEnd?: true };
};

/** The search rows of the shell's destinations; the page carries each link once, without the fields a row repeats. */
const searchItems = () => {
  const data = readShellData();
  if (!data) return [];
  const apps = data.apps.map((app) => ({
    id: app.id,
    name: app.label,
    icon: app.iconClass,
    nav: { href: app.href },
    searchLinks: data.searchLinks[app.id],
  }));
  return navigationSearchItems(
    apps,
    apps.map((app) => app.id),
  );
};

// The shell owns swaps, the document owns in-place island navigations. One bar covers either.
function installNavigationProgress(canvas: Element) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let pending = false;
  const sync = () => {
    const next = canvas.hasAttribute("data-nav-pending") || document.documentElement.hasAttribute("data-nav-pending");
    if (next === pending) return;
    pending = next;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    if (pending) {
      canvas.setAttribute("data-nav-progress", "");
      timer = setTimeout(() => canvas.setAttribute("data-nav-wait", ""), 200);
    } else if (canvas.hasAttribute("data-nav-progress")) {
      canvas.removeAttribute("data-nav-wait");
      // Give the full bar a paint even on throttled displays before fading it out.
      timer = setTimeout(() => {
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => canvas.removeAttribute("data-nav-progress"));
        });
      }, 160);
    }
  };
  const observer = new MutationObserver(sync);
  observer.observe(canvas, { attributeFilter: ["data-nav-pending"] });
  observer.observe(document.documentElement, { attributeFilter: ["data-nav-pending"] });
  sync();
  return () => {
    observer.disconnect();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    canvas.removeAttribute("data-nav-progress");
    canvas.removeAttribute("data-nav-wait");
  };
}

export default function ShellRuntime(props: ShellRuntimeProps) {
  const canvas = !isServer && document.querySelector(".cloud-app-canvas");
  if (canvas) onCleanup(installNavigationProgress(canvas));
  if (canvas && canvas.hasAttribute("data-nav-shell")) {
    // A page the gateway would not answer within its idle timeout loads as a document rather than staying pending.
    // A pressed link starts its request early; the session generation cookie keeps every page of an earlier session out.
    onCleanup(
      installPageSwap({
        timeout: REQUEST_IDLE_TIMEOUT_SECONDS * 1000,
        generationCookie: SESSION_GENERATION_COOKIE,
        prefetch: true,
      }),
    );
    const shell = readShellData();
    if (shell?.profile && shell.appId) onCleanup(reportPageSwapFallbacks(shell.appId));
  }
  const locale = useLocale();
  const t = () => platformMessages.resolve([locale()]).t;
  onMount(() => {
    syncTimezoneCookie(true, props.renderedTimeZone);
    onCleanup(watchUserSignOut());
  });
  // A soft refresh that waits for unsaved work says so, with a way to try again.
  onMount(() => {
    if (!document.querySelector(".cloud-app-canvas[data-nav-shell]")) return;
    onCleanup(installRefreshNotice(() => ({ title: t().newerDataAvailable, message: t().newerDataWaits, action: t().refreshPage })));
  });
  onMount(() => {
    if (props.appAccess) onCleanup(installAppAccessRecovery(props.appAccess));
  });
  onMount(() =>
    onCleanup(
      installMaintenanceNotice({
        locale,
        appName: (appId) => readShellData()?.apps.find((app) => app.id === appId)?.label,
        bypass: props.maintenance?.bypass === true,
        canEnd: props.maintenance?.canEnd === true,
      }),
    ),
  );
  onMount(() => onCleanup(installInputModeController()));
  if (props.privacy) {
    const privacy = props.privacy;
    const [available, setAvailable] = createSignal(false);
    const [timer, setTimer] = createSignal(privacy.timerSeconds);
    const text = () => privacyScreenMessages.resolve([locale()]).t;
    // Installed before the command shortcuts, so its key handling sees a key first while the screen is on.
    onMount(() => {
      // Phones and touch-only tablets lock themselves, and every touch would lift the screen at once.
      if (!window.matchMedia("(any-pointer: fine)").matches) return;
      setAvailable(true);
      onCleanup(onPrivacyTimer(setTimer));
      onCleanup(
        installPrivacyScreen({
          timerSeconds: privacy.timerSeconds,
          text: () => ({ ...text(), tabTitle: privacy.name }),
          // Without the command menu, as in pop-out editors, the runtime owns Cmd/Ctrl+. itself.
          shortcut: !props.commands,
        }),
      );
    });
    createEffect(() => {
      if (!available()) return;
      const messages = text();
      onCleanup(
        registerContextAwareCommand({
          id: "cloud.privacy.now",
          title: messages.commandNow,
          description: messages.commandNowDescription,
          icon: "ti ti-eye-off",
          keywords: messages.keywords.split(" "),
          shortcut: PRIVACY_SHORTCUT,
          action: requestPrivacyScreen,
        }),
      );
      onCleanup(
        registerContextAwareCommand({
          id: "cloud.privacy.timer",
          title: messages.commandTimer,
          description: messages.commandTimerDescription({ value: privacyTimerPhrase(messages, timer()) }),
          icon: "ti ti-clock",
          keywords: messages.keywords.split(" "),
          action: () => void swapPage(PRIVACY_SETTINGS_HREF),
        }),
      );
    });
  }
  onMount(() => {
    const browserSession = props.browserSession;
    if (!browserSession) return;
    // The dialog code loads with the first warning, not with every page; one chain keeps open and close in order.
    let render: Promise<((warning: IdleWarning | null) => void) | undefined> | undefined;
    const warn = (warning: IdleWarning | null) => {
      render ??= importOnDemand(() => import("./idle-warning")).then((loaded) => loaded?.createIdleWarning(locale));
      void render.then((show) => show?.(warning));
    };
    onCleanup(installSharedWorkstation(browserSession, warn));
  });

  const togglePanel = () => {
    window.dispatchEvent(new CustomEvent<PanelRequest>("cloud.panel.request", { detail: { action: "toggle" } }));
  };
  if (props.panel) {
    onMount(() => {
      let stopped = false;
      let dispose: (() => void) | undefined;
      const load = async (request?: PanelRequest) => {
        const panel = await importOnDemand(() => import("../browser/panel-slot"));
        if (!panel || stopped) return;
        dispose ??= panel.installPanelSlot();
        if (request) panel.handlePanelRequest(request);
        return true;
      };
      // Keep a click on the server-rendered trigger while the controller's chunk is still loading.
      const menuPlaceholder = document.querySelector<HTMLButtonElement>("[data-cloud-panel-menu] button");
      const openMenu = () => {
        void load().then((loaded) => {
          if (loaded && !stopped && !menuPlaceholder?.isConnected)
            document.querySelector<HTMLButtonElement>("[data-cloud-panel-menu] button")?.click();
        });
      };
      menuPlaceholder?.addEventListener("click", openMenu);
      const request = (event: CustomEvent<PanelRequest>) => {
        const detail = event.detail;
        if (detail.action === "open") {
          if (detail.accepted || !readShellData()?.panel?.providers.some((provider) => provider.id === detail.provider)) return;
          detail.accepted = true;
        }
        void load(event.detail);
      };
      const key = (event: KeyboardEvent) => {
        const apple = keyboardPlatform() === "apple";
        if (
          event.defaultPrevented ||
          event.isComposing ||
          event.repeat ||
          event.altKey ||
          event.shiftKey ||
          event.key.toLowerCase() !== "j" ||
          event.metaKey !== apple ||
          event.ctrlKey !== !apple
        )
          return;
        event.preventDefault();
        togglePanel();
      };
      // The panel controller loads lazily; it reads this mark to recheck consent after a restore it did not see.
      const restored = (event: PageTransitionEvent) => {
        if (event.persisted) document.documentElement.setAttribute("data-cloud-page-restored", "");
      };
      window.addEventListener("pageshow", restored);
      window.addEventListener("cloud.panel.request", request);
      if (!props.commands) window.addEventListener("keydown", key);
      if (document.querySelector('.cloud-app-canvas[data-panel="open"]')) void load();
      onCleanup(() => {
        stopped = true;
        dispose?.();
        menuPlaceholder?.removeEventListener("click", openMenu);
        window.removeEventListener("pageshow", restored);
        window.removeEventListener("cloud.panel.request", request);
        window.removeEventListener("keydown", key);
      });
    });
  }

  if (props.workspace) {
    onMount(() => {
      const appId = props.workspace?.appId;
      const install = () =>
        installAppWorkspaceController({
          readState: () => readAppWorkspaceLayoutCookie(document.cookie, appId),
          writeState: (state) => {
            if (appId) writeAppWorkspaceLayoutCookie(appId, state);
          },
        });
      let dispose = install();
      // The controller reads the saved layout once; a swapped page may carry sizes another tab saved since.
      const swapped = () => {
        dispose();
        dispose = install();
      };
      window.addEventListener("ssr:nav-swapped", swapped);
      onCleanup(() => {
        window.removeEventListener("ssr:nav-swapped", swapped);
        dispose();
      });
    });
  }
  if (props.pageTrail) {
    onMount(() => {
      const messages = t();
      const disposeTitles = installPageTitleController(document);
      const disposeFollow = followPageTrail(document);
      const disposeRuntime = installPageTrailRuntime((page) => ({
        title: messages.pageUp({ page }),
        description: messages.pageUpDescription,
      }));
      onCleanup(() => {
        disposeTitles();
        disposeFollow();
        disposeRuntime();
      });
    });
  }
  if (props.focus) {
    const [hidden, setHidden] = createSignal(false);
    const [available, setAvailable] = createSignal(false);
    onMount(() => {
      setHidden(readShellFocus());
      const media = window.matchMedia("(min-width: 1024px)");
      const resize = () => setAvailable(media.matches);
      const change = (event: Event) => setHidden((event as CustomEvent<{ hidden: boolean }>).detail.hidden);
      const dispose = attachShellFocusControls();
      resize();
      media.addEventListener("change", resize);
      window.addEventListener(SHELL_FOCUS_CHANGE_EVENT, change);
      onCleanup(() => {
        dispose();
        media.removeEventListener("change", resize);
        window.removeEventListener(SHELL_FOCUS_CHANGE_EVENT, change);
      });
    });
    createEffect(() => {
      if (!available()) return;
      onCleanup(
        registerContextAwareCommand({
          id: "cloud.shell.focus",
          title: hidden() ? t().showSidebar : t().hideSidebar,
          description: t().sidebarCommandDescription,
          icon: hidden() ? "ti ti-layout-sidebar-left-expand" : "ti ti-layout-sidebar-left-collapse",
          shortcut: "mod+\\",
          action: toggleShellFocus,
        }),
      );
    });
  }
  if (props.commands) {
    const host = createGlobalSearchHost(searchItems, props.commands.searchResources, props.commands.listWidth);
    onMount(() => onCleanup(registerGlobalSearchHost(host.open, host.dispose)));
    // Command schemas and the capability client load with the first shortcut.
    onMount(() =>
      onCleanup(
        attachCommandShortcuts(
          (command) =>
            void importOnDemand(() => import("../browser/commands")).then((commands) => commands?.runContextAwareCommand(command)),
        ),
      ),
    );
    createEffect(() => {
      for (const command of shellShortcuts(t(), { panel: props.panel })) {
        onCleanup(
          registerContextAwareCommand({
            ...command,
            action: command.id === "cloud.panel" ? togglePanel : { search: {} },
          }),
        );
      }
    });
  }
  onMount(() => {
    if (props.push) {
      void import("../browser/notifications")
        .then(({ browserNotificationClient }) => browserNotificationClient.refreshExisting())
        .catch((error) => {
          console.warn("[notifications] Failed to refresh the browser endpoint", error);
        });
    }
    if (props.announcements?.entries.length) {
      const announcements = props.announcements;
      void importOnDemand(() => import("./announcements-dialog")).then((loaded) => loaded?.openAnnouncementsDialog(announcements));
    }
    if (props.banners) {
      const dismiss = (event: MouseEvent) => {
        if (!(event.target instanceof Element)) return;
        const button = event.target.closest<HTMLButtonElement>("[data-cloud-announcement-dismiss]");
        if (!button) return;
        const version = Number(button.dataset.cloudAnnouncementDismiss);
        const next = mergeAnnouncementCookieState(parseAnnouncementCookieHeader(document.cookie), { dismissedBannerVersions: [version] });
        document.cookie = `${ANNOUNCEMENTS_COOKIE}=${serializeAnnouncementCookieState(next)}; Path=/; Max-Age=${ANNOUNCEMENTS_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
        const banner = button.closest(".cloud-announcement");
        const list = banner?.parentElement;
        banner?.remove();
        if (list && !list.querySelector(".cloud-announcement")) list.remove();
      };
      document.addEventListener("click", dismiss);
      onCleanup(() => document.removeEventListener("click", dismiss));
    }
  });
  return null;
}
