import { formatShortcut, IconButton, useLocale } from "@k2b/ui";
import { For, onCleanup, onMount } from "solid-js";
import { openPageSearch, returnPageSearchFocus } from "../browser/page-search";
import { importOnDemand } from "../browser/reload";
import { openGlobalSearch } from "../browser/search";
import { createBusyAction } from "./busy-action";
import { platformMessages } from "./platform-messages";
import { RailItemHint } from "./RailItemHint";
import { useShellData } from "./shell-data";

type GlobalSearchTriggerProps = {
  variant: "header" | "rail";
  /** On a v2 page, prefer a visible page field, then the workspace action, then global search. */
  page?: boolean;
  class?: string;
};

/** Opens the spotlight-style global search dialog from nav/header trigger points. */
export default function GlobalSearchTrigger(props: GlobalSearchTriggerProps) {
  const locale = useLocale();
  const t = () => platformMessages.resolve([locale()]).t;
  const data = useShellData();

  const action = createBusyAction();
  const open = () =>
    action.run(
      () => importOnDemand(() => import("./GlobalSearchDialog")),
      () => openGlobalSearch(),
    );

  if (props.variant === "rail") {
    let target: HTMLButtonElement | undefined;
    // The wide rail shows the shortcut's caps beside "Suche". They are drawn, not written: as text ("Ctrl K") they
    // would be words on the button its name "Globale Suche öffnen" does not have (WCAG 2.5.3, axe
    // `label-content-name-mismatch`); `aria-keyshortcuts` tells assistive technology the shortcut.
    const keys = () => formatShortcut("mod+k", { platform: data?.platform ?? "other", locale: locale() }).keys;
    return (
      <>
        <button
          ref={target}
          type="button"
          class={`rail-item ${props.class ?? ""}`}
          onClick={open}
          aria-busy={action.busy() ? "true" : undefined}
          aria-label={t().openGlobalSearch}
          aria-keyshortcuts={data?.platform === "apple" ? "Meta+K" : "Control+K"}
        >
          <i class={`${action.busy() ? "ti ti-loader-2 animate-spin" : "ti ti-search"} text-xl`} />
          <span class="rail-item-label">{t().railSearch}</span>
          <kbd class="k2b-kbd rail-item-keys" aria-hidden="true">
            <span class="k2b-kbd__keys">
              <For each={keys()}>{(key) => <kbd class="k2b-kbd__key" data-key={key.label} />}</For>
            </span>
          </kbd>
        </button>
        <RailItemHint target={() => target} content={t().searchShortcut} />
      </>
    );
  }

  // on a v2 page, Escape in the head's search brings the focus back to this button; the app menu (the phone's sheet)
  // opens the global search through this button's deed
  let button: HTMLButtonElement | undefined;
  onMount(() => {
    if (props.page) onCleanup(returnPageSearchFocus(() => button));
    window.cloud ??= {};
    window.cloud.openGlobalSearch = open;
    onCleanup(() => {
      if (window.cloud?.openGlobalSearch === open) delete window.cloud.openGlobalSearch;
    });
  });
  return (
    <IconButton
      ref={button}
      class={props.class}
      onClick={() => {
        if (props.page) {
          if (openPageSearch()) return;
          const workspace = window.__cloudWorkspaceNavigation;
          if (workspace?.owner.isConnected && workspace.openSearch?.()) return;
        }
        open();
      }}
      aria-busy={action.busy() ? "true" : undefined}
      label={props.page ? t().search : t().openGlobalSearch}
      title={props.page ? undefined : t().searchShortcut}
    >
      <i class={`${action.busy() ? "ti ti-loader-2 animate-spin" : "ti ti-search"} text-base`} />
    </IconButton>
  );
}
