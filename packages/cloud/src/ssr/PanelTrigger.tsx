import { IconButton, useLocale } from "@k2b/ui";
import { createSignal, onCleanup, onMount } from "solid-js";
import { isServer } from "solid-js/web";
import type { PanelRequest } from "../browser/panel";
import { platformMessages } from "./platform-messages";
import { RailItemHint } from "./RailItemHint";
import { useShellData } from "./shell-data";

/** Opens or closes the Assistant panel. */
export default function PanelTrigger(props: { open?: boolean; variant?: "rail" | "header" }) {
  const locale = useLocale();
  const data = useShellData();
  const t = () => platformMessages.resolve([locale()]).t;
  const title = () => t().panelShortcut({ mod: data?.platform === "apple" ? "⌘" : "Ctrl+" });
  // The lazy controller may have changed state before this island mounts.
  const readOpen = () =>
    document
      .querySelector(".cloud-app-canvas")
      ?.getAttribute(window.matchMedia("(min-width: 1024px)").matches ? "data-panel" : "data-panel-sheet") === "open";
  const [open, setOpen] = createSignal(isServer ? !!props.open : readOpen());
  onMount(() => {
    const changed = (event: WindowEventMap["cloud.panel.state"]) => setOpen(event.detail.open);
    window.addEventListener("cloud.panel.state", changed);
    onCleanup(() => window.removeEventListener("cloud.panel.state", changed));
  });
  const label = () => (open() ? t().closePanel : t().openPanel);
  const icon = () => (open() ? "ti ti-layout-sidebar-right-collapse" : "ti ti-layout-sidebar-right-expand");
  const toggle = () => window.dispatchEvent(new CustomEvent<PanelRequest>("cloud.panel.request", { detail: { action: "toggle" } }));
  if (props.variant === "header")
    return (
      <IconButton
        label={label()}
        title={title()}
        aria-controls="cloud-panel"
        aria-expanded={open()}
        data-cloud-panel-toggle=""
        onClick={toggle}
      >
        <i class={`${icon()} text-base`} aria-hidden="true" />
      </IconButton>
    );
  let target: HTMLButtonElement | undefined;
  return (
    <>
      <button
        ref={target}
        type="button"
        class="rail-item rail-item-panel"
        aria-label={label()}
        aria-controls="cloud-panel"
        aria-expanded={open()}
        data-cloud-panel-toggle=""
        onClick={toggle}
      >
        <i class={`${icon()} text-xl`} aria-hidden="true" />
        <span class="rail-item-label">{t().railPanel}</span>
      </button>
      <RailItemHint target={() => target} content={title()} />
    </>
  );
}
