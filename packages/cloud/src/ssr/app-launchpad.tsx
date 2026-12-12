import { IconButton, useLocale } from "@k2b/ui";
import { createEffect, createMemo } from "solid-js";
import { importOnDemand } from "../browser/reload";
import type { AppLaunchpadApp, AppLaunchpadContext, AppLaunchpadLegalLink } from "./AppLaunchpadPanel";
import { createBusyAction } from "./busy-action";
import { platformMessages } from "./platform-messages";
import { RailItemHint } from "./RailItemHint";
import { readShellData } from "./shell-data";

export type { AppLaunchpadApp, AppLaunchpadLegalLink } from "./AppLaunchpadPanel";

declare global {
  interface Window {
    __cloudAppLaunchpad?: AppLaunchpadContext;
    cloud?: {
      openAppLaunchpad?: () => void;
      /** The global search, as the phone bar's search button opens it (set while that button is on the page). */
      openGlobalSearch?: () => void;
    };
  }
}

const readEmbeddedContext = (): AppLaunchpadContext | undefined => {
  const data = readShellData();
  if (!data) return undefined;
  return {
    apps: data.apps,
    profile: data.profile
      ? {
          userId: data.profile.userId,
          name: data.profile.name,
          theme: data.theme,
          ...(data.profile.appHref === "/me/security" ? { appHref: data.profile.appHref } : {}),
        }
      : undefined,
    legalLinks: data.legalLinks,
  };
};

export function setAppLaunchpadContext(
  apps: AppLaunchpadApp[],
  legalLinks: AppLaunchpadLegalLink[] = [],
  profile?: AppLaunchpadContext["profile"],
) {
  if (typeof window === "undefined") return;
  window.__cloudAppLaunchpad = { apps, legalLinks, profile };
  window.cloud ??= {};
  window.cloud.openAppLaunchpad = () => {
    openAppLaunchpad();
  };
}

/** Every caller of the public opener shares one load, so a double click opens one dialog. */
let launchpadPending: Promise<void> | undefined;

export function openAppLaunchpad(apps?: AppLaunchpadApp[], legalLinks?: AppLaunchpadLegalLink[], profile?: AppLaunchpadContext["profile"]) {
  if (typeof window === "undefined" || launchpadPending) return;
  const context = apps ? { apps, legalLinks: legalLinks ?? [], profile } : (window.__cloudAppLaunchpad ?? readEmbeddedContext());
  if (!context) return;
  window.__cloudAppLaunchpad = context;
  launchpadPending = importOnDemand(() => import("./launchpad-surface"))
    .then((loaded) => loaded?.openLaunchpadSurface(context))
    .finally(() => {
      launchpadPending = undefined;
    });
  return launchpadPending;
}

export function AppLaunchpadProvider(props: AppLaunchpadContext) {
  createEffect(() => {
    setAppLaunchpadContext(props.apps, props.legalLinks, props.profile);
  });

  return <span class="hidden" data-cloud-app-launchpad-provider />;
}

export function AppLaunchpadButton(
  props: AppLaunchpadContext & {
    variant: "rail" | "header" | "title" | "menu";
    label?: string;
    /** The title stands for a v2 page's navigation on the phone (`data-k2-host-navigation`); only for `"title"`. */
    hostsNavigation?: boolean;
  },
) {
  const locale = useLocale();
  const t = () => platformMessages.resolve([locale()]).t;
  const action = createBusyAction();
  // The loaded launchpad reads this after an async boundary, outside a Solid owner.
  const profile = createMemo(() => props.profile);
  const open = () =>
    action.run(
      () => importOnDemand(() => import("./launchpad-surface")),
      (loaded) => {
        const context = { apps: props.apps, legalLinks: props.legalLinks, profile: profile() };
        window.__cloudAppLaunchpad = context;
        loaded.openLaunchpadSurface(context);
      },
    );

  if (props.variant === "rail") {
    let target: HTMLButtonElement | undefined;
    return (
      <>
        <button
          ref={target}
          type="button"
          class="rail-item shrink-0"
          data-cloud-launchpad
          aria-label={props.label ?? t().openApps}
          onClick={open}
          aria-busy={action.busy() ? "true" : undefined}
        >
          <i class={`${action.busy() ? "ti ti-loader-2 animate-spin" : "ti ti-grid-dots"} text-xl`} aria-hidden="true" />
          <span class="rail-item-label">{t().apps}</span>
        </button>
        <RailItemHint target={() => target} content={props.label ?? t().apps} />
      </>
    );
  }

  // The page title as the app menu's trigger on phones; global.css shows it only when the page has app navigation.
  if (props.variant === "title") {
    return (
      <button
        type="button"
        class="layout-header-title-menu"
        aria-haspopup="dialog"
        // the host's button for a v2 page's navigation: a drawer that closes because this bar took it hands its focus here
        data-k2-host-navigation-button={props.hostsNavigation ? "" : undefined}
        onClick={open}
        aria-busy={action.busy() ? "true" : undefined}
      >
        <span class="truncate font-semibold">{props.label}</span>
        <span class="sr-only">{`, ${t().appMenu}`}</span>
        <i class={action.busy() ? "ti ti-loader-2 animate-spin" : "ti ti-chevron-down"} aria-hidden="true" />
      </button>
    );
  }

  if (props.variant === "header") {
    return (
      <IconButton label={props.label ?? t().openApps} onClick={open} aria-busy={action.busy() ? "true" : undefined}>
        <i class={`${action.busy() ? "ti ti-loader-2 animate-spin" : "ti ti-grid-dots"} text-lg`} />
      </IconButton>
    );
  }

  return (
    <button
      type="button"
      class="flex w-full items-center gap-3 px-4 py-2 text-sm transition-colors hover:bg-white/30 dark:hover:bg-white/10 not-dark:text-zinc-700 dark:text-zinc-300"
      onClick={open}
      aria-busy={action.busy() ? "true" : undefined}
    >
      <i class={action.busy() ? "ti ti-loader-2 animate-spin" : "ti ti-grid-dots"} />
      <span>{props.label ?? t().apps}</span>
    </button>
  );
}
