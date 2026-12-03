import { createSignal, onMount, Show } from "solid-js";
import { useLocale } from "../intl/locale";
import type { RailFold, RailLook } from "./columns-context";
import { countIn, type NavItem } from "./components";
import { type MenuItem, RailMenu } from "./menu";
import { keepSidebar } from "./rail-keep";
import { railWords } from "./rail-messages";
import type { Action } from "./types";

/** Where `attachWorkspace` keeps the way to narrow or open a workspace's sidebar (also in attach.tsx). */
const collapseKey = Symbol.for("k2b.ui.v2.collapseSidebar");

/** The entries of a fold as a menu beside the rail. */
const entries = (items: readonly NavItem[], locale: string): MenuItem[] =>
  items.map((item) => ({
    label: item.label,
    icon: item.icon,
    color: item.color,
    href: item.href,
    onNavigate: item.onNavigate,
    onClick: item.onClick,
    page: item.current,
    meta: item.count === undefined ? undefined : countIn(item.count, locale),
    items: item.items && entries(item.items, locale),
  }));

/** A fold in the rail: its symbol opens its entries as a menu to the side (v2.css shows it or the fold's own button). */
const Fold = (props: RailFold) => {
  const locale = useLocale();
  const [side, setSide] = createSignal<"left" | "right">("right");
  let root: HTMLSpanElement | undefined;
  onMount(() => {
    if (root && getComputedStyle(root).direction === "rtl") setSide("left");
  });
  const count = () => (props.item.count === undefined ? undefined : countIn(props.item.count, locale()));
  return (
    <span class="k2-nav-rail" data-holds-current={props.current ? "" : undefined} ref={root}>
      <RailMenu
        icon={props.item.icon}
        label={[props.item.spokenLabel ?? props.item.label, count()].filter(Boolean).join(", ")}
        items={[{ title: props.item.label, items: entries(props.items, locale()) }]}
        side={side()}
      />
      <Show when={count()}>
        <span class="k2-ni-count" aria-hidden="true" />
      </Show>
    </span>
  );
};

const named = (items: readonly NavItem[] = []) => items.every((item) => !item.items || item.icon);

/** A symbol for every deed over the groups. */
const signed = (deeds: readonly (Action | undefined)[]) => deeds.every((deed) => !deed || deed.icon);

/**
 * The rail of a sidebar, for `Workspace collapsible={navRail}`: it brings the rail's code along, so a sidebar that never
 * narrows loads none of it. A rail shows symbols only: a tree, a search field, a switcher, the app's own rows, a fold or
 * a deed without an `icon` have none to show, and keep their sidebar from it.
 */
export const navRail: RailLook = {
  fits: (nav, own) =>
    !nav.search &&
    !own &&
    signed([nav.primary, ...(nav.actions ?? [])]) &&
    nav.groups.every((group) => group.items !== undefined && named(group.items)) &&
    named(nav.foot),
  // `attachWorkspace` does it, keeps the focus and tells the page. Until it is there the seam does it alone, keeps it for
  // the next page or, where the page names no cookie, leaves it, so the frame tells the page once it has loaded.
  collapse: (workspace, collapsed) => {
    const set: unknown = Reflect.get(workspace, collapseKey);
    if (typeof set === "function") return set(collapsed);
    workspace.toggleAttribute("data-collapsed", collapsed);
    if (!keepSidebar(collapsed)) Reflect.set(workspace, collapseKey, collapsed);
  },
  words: railWords,
  fold: Fold,
};
