import { i18n } from "@k2b/stdlib";
import type { JSX } from "solid-js";
import { useLocale } from "../intl/locale";
import { Icon } from "./icon";

/** The words of a sidebar the person may put away, in a catalog of its own: a page without it loads none of them. */
const sidebarMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { hideSidebar: "Hide sidebar" },
    de: { hideSidebar: "Seitenleiste ausblenden" },
  },
});

export const checkSidebarMessages = () => sidebarMessages.check();

/** A sidebar the person may put away (`collapsibleSidebar`), as `Workspace` `sidebarCollapse`. */
export type SidebarCollapse = {
  /** Whether the sidebar is away now. */
  collapsed: boolean;
  /** The button at the end of the `Nav`'s title row that puts the sidebar away (internal: `Nav` places it). */
  button: () => JSX.Element;
  /**
   * The head's button was pressed (internal: `Workspace` calls it): a sidebar that is away comes back as a column;
   * where it is a drawer the button opens the drawer, as always.
   */
  restore: (event: MouseEvent, head: Element | null | undefined, aside: HTMLElement | undefined) => void;
};

/**
 * Lets the person put the sidebar away on a wide screen: a button at the end of the `Nav`'s title row puts it away, the
 * button at the start of the head brings it back, and the focus goes with each. The page holds `collapsed`, as a
 * setting of the person, so the server's page shows the same after a reload; `onChange` gets the new state. A part of
 * its own, as `navDrop`: a workspace whose sidebar stays loads none of it. On the phone the sidebar is away anyway.
 */
export const collapsibleSidebar = (state: { collapsed: boolean; onChange: (collapsed: boolean) => void }): SidebarCollapse => ({
  collapsed: state.collapsed,
  button: () => {
    const locale = useLocale();
    const label = () => sidebarMessages.resolve([locale()]).t.hideSidebar;
    return (
      <button
        type="button"
        class="k2-btn k2-nav-away"
        data-variant="ghost"
        data-icon-only=""
        aria-label={label()}
        title={label()}
        onClick={(event) => {
          const workspace = event.currentTarget.closest(".k2-ws");
          state.onChange(true);
          requestAnimationFrame(() => workspace?.querySelector<HTMLElement>(".k2-ws-toggle")?.focus());
        }}
      >
        <Icon name="layout-sidebar-left-collapse" />
      </button>
    );
  },
  restore: (event, head, aside) => {
    if (!state.collapsed || !head || getComputedStyle(head).getPropertyValue("--k2-ws-narrow").trim() === "1") return;
    event.preventDefault();
    state.onChange(false);
    requestAnimationFrame(() => aside?.querySelector<HTMLElement>(".k2-nav-away")?.focus());
  },
});
