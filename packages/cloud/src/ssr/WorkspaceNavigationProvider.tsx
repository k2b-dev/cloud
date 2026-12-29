import type { NavigationController, NavigationItem } from "@k2b/ui";
import type { NavSearch } from "@k2b/ui/v2";
import { isServer } from "solid-js/web";
import { markShellContent } from "./shell-content-state";
import { holdsCurrent, type PageMenu, provideWorkspaceNavigation } from "./workspace-navigation";

/** The first `limit` rows of the tree in reading order, and beyond them only the way to the open entry. */
const firstRows = (items: readonly NavigationItem[], limit: number): NavigationItem[] => {
  let left = limit;
  const take = (list: readonly NavigationItem[]): NavigationItem[] =>
    list.flatMap((item) => {
      const shown = left > 0;
      if (shown) left--;
      const children = item.children ? take(item.children) : undefined;
      if (!shown && !holdsCurrent(item)) return [];
      return [children ? { ...item, children } : item];
    });
  return take(items);
};

/**
 * Use within an existing app island when navigation includes local actions. The page carries a snapshot of the
 * entries for a menu opened before the island runs; `entries` bounds it to that many rows (and the way to the open
 * one), so a long navigation does not weigh on every page.
 */
export default function WorkspaceNavigationProvider(props: {
  navigation: NavigationController;
  label: string;
  entries?: number;
  /** The page's menu "…", which the phone bar repeats beside its search (see `V2WorkspaceNavigation` `menu`). */
  menu?: () => PageMenu | undefined;
  /** The search of the entries, which the phone menu shows above them (see `V2WorkspaceNavigation` `filter`). */
  filter?: () => NavSearch | undefined;
}) {
  let owner!: HTMLScriptElement;
  // The phone header shows the navigation's menu instead of the app title, and the page's menu beside its search.
  if (isServer) {
    markShellContent("workspaceNavigation");
    if (props.menu?.()) markShellContent("pageMenu");
  }
  provideWorkspaceNavigation(props.navigation, {
    label: () => props.label,
    owner: () => owner,
    menu: () => props.menu?.(),
    filter: () => props.filter?.(),
  });
  const snapshot = () => {
    const switcher = props.navigation.switcher?.();
    const menu = props.menu?.();
    return {
      label: props.label,
      ...(menu ? { menu: { label: menu.label, items: menu.items } } : {}),
      items: props.entries === undefined ? props.navigation.items() : firstRows(props.navigation.items(), props.entries),
      ...(switcher
        ? {
            switcher: {
              currentId: switcher.currentId,
              label: switcher.label,
              description: switcher.description,
              icon: switcher.icon,
              color: switcher.color,
              switchLabel: switcher.switchLabel,
            },
          }
        : {}),
    };
  };
  return (
    <script
      ref={owner}
      type="application/json"
      data-cloud-workspace-navigation
      // Before mount the shell reads the server snapshot. Once mounted it asks the live controller directly.
      innerHTML={isServer ? JSON.stringify(snapshot()).replace(/</g, "\\u003c") : ""}
    />
  );
}
