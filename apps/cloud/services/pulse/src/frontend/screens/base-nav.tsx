import { swapPage } from "@k2b/ssr/nav";
import type { NavGroup, NavItem } from "@k2b/ui/v2";
import { type Accessor, createSignal, type JSX } from "solid-js";
import type { PulseBaseNav, PulseNav } from "../../contracts";
import { usePulseMessages } from "../use-messages";
import { NewBaseDialog } from "./base-lifecycle";
import { useScreenMessages } from "./messages";
import { baseColor, iconName } from "./store-state";

export const baseHref = (baseId: string, view: "sources" | "sql" | "settings" = "sources") =>
  `/app/pulse/${encodeURIComponent(baseId)}${view === "sources" ? "" : `/${view}`}`;

const navItem = (base: PulseBaseNav, currentId: string): NavItem => ({
  label: base.name,
  icon: iconName(base.icon),
  color: baseColor(base.color),
  href: baseHref(base.id),
  current: base.id === currentId,
  // a store that needs attention, a deletion that runs or stopped: the dot says it where the base is named
  dot: base.state === "failed" || base.state === "deletion-failed" ? "bad" : base.state === "deleting" ? "running" : undefined,
});

/**
 * The sidebar's groups: the bases with "Neue Basis" as their deed (the open one always among them), and for their
 * admins the bases whose deletion runs or failed, each leading to its page where the deletion is followed or resumed.
 * There is no list of all bases.
 */
export const baseNavGroups = (
  nav: PulseNav,
  currentId: string,
  words: { bases: string; newBase: string; deleting: string },
  onNew: () => void,
): NavGroup[] => [
  {
    label: words.bases,
    action: { label: words.newBase, icon: "plus", onClick: onNew },
    items: nav.bases.map((base) => navItem(base, currentId)),
  },
  ...(nav.deleting.length > 0 ? [{ label: words.deleting, items: nav.deleting.map((base) => navItem(base, currentId)) }] : []),
];

/** The sidebar of Pulse's pages: the bases as places, "Neue Basis" as the deed of their group, and the deletions their admins follow. */
export const createBaseNav = (nav: PulseNav, currentId: Accessor<string>, onNew?: () => void) => {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const [creating, setCreating] = createSignal(false);
  const groups = () =>
    baseNavGroups(
      nav,
      currentId(),
      { bases: words().bases, newBase: t().newBase, deleting: words().deletingTitle },
      onNew ?? (() => setCreating(true)),
    );
  const dialog = (): JSX.Element => (
    <NewBaseDialog open={creating()} onOpenChange={setCreating} onCreated={(base) => void swapPage(baseHref(base.id))} />
  );
  return { groups, dialog };
};
