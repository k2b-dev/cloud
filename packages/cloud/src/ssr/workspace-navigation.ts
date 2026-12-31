import { type AppWorkspaceSidebarSwitcherProps, createNavigation, type NavigationController, type NavigationItem } from "@k2b/ui";
import type { NavSearch } from "@k2b/ui/v2";
import { createEffect, createSignal, onCleanup, onMount } from "solid-js";

/** The page's menu "…" that the phone bar repeats: its entries as the shell's rows, and how to run an action. */
export type PageMenu = {
  label: string;
  items: readonly NavigationItem[];
  /**
   * Opens the page's own hosted "…" (`Menu hosted`, `hostedMenus` of `@k2b/ui/v2`) against the bar's button, with every
   * entry as its head holds it: the id of the open menu and a promise that resolves once it closes; `undefined` where
   * the page has none. Only in the browser, never in the page's snapshot.
   */
  open?: (anchor: HTMLElement) => { menu: string; closed: Promise<void> } | undefined;
  run: (action: string) => void;
};
export type WorkspaceNavigationState = {
  navigation: NavigationController;
  label: string;
  owner: Element;
  menu?: PageMenu;
  openSearch?: () => boolean;
  /** The search of the navigation's own entries (`Nav search`), which the page filters itself; the menu shows its field. */
  filter?: NavSearch;
};
const changedEvent = "cloud:workspace-navigation";
/** The page's menu changed; the phone bar listens without making the navigation's entries (see `listeners`). */
const menuEvent = "cloud:page-menu";

declare global {
  interface Window {
    __cloudWorkspaceNavigation?: WorkspaceNavigationState;
  }
}

/** Whether the entry is the open one or holds it in its folds. */
export const holdsCurrent = (item: NavigationItem): boolean => !!item.active || (item.children ?? []).some(holdsCurrent);

/** How many listeners the navigation has: the phone menu while it is open. Only then are its entries made. */
const [listeners, setListeners] = createSignal(0);

/** Bind only the outer application's navigation. Nested workspaces do not register. */
export function provideWorkspaceNavigation(
  navigation: NavigationController,
  options: { label: () => string; owner: () => Element; menu?: () => PageMenu | undefined; filter?: () => NavSearch | undefined },
) {
  onMount(() => {
    const state: WorkspaceNavigationState = { navigation, label: options.label(), owner: options.owner() };
    window.__cloudWorkspaceNavigation = state;
    createEffect(() => {
      // a long navigation (a base with a thousand tables) is no work for a page whose menu never opens
      if (listeners() > 0) navigation.items();
      state.label = options.label();
      state.filter = options.filter?.();
      window.dispatchEvent(new Event(changedEvent));
    });
    createEffect(() => {
      state.menu = options.menu?.();
      window.dispatchEvent(new Event(menuEvent));
    });
    onCleanup(() => {
      if (window.__cloudWorkspaceNavigation !== state) return;
      delete window.__cloudWorkspaceNavigation;
      window.dispatchEvent(new Event(changedEvent));
      window.dispatchEvent(new Event(menuEvent));
    });
  });
}

function validItems(value: unknown): value is NavigationItem[] {
  return (
    Array.isArray(value) &&
    value.every((entry) => {
      if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || typeof entry.label !== "string") return false;
      if (entry.href !== undefined && typeof entry.href !== "string") return false;
      if (entry.action !== undefined && typeof entry.action !== "string") return false;
      return (
        (entry.children === undefined || validItems(entry.children)) &&
        (entry.actions === undefined || validItems(entry.actions)) &&
        (entry.inlineActions === undefined || validItems(entry.inlineActions))
      );
    })
  );
}

function readSwitcher(value: unknown): AppWorkspaceSidebarSwitcherProps | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    !("currentId" in value) ||
    typeof value.currentId !== "string" ||
    !("label" in value) ||
    typeof value.label !== "string" ||
    !("icon" in value) ||
    typeof value.icon !== "string" ||
    !("switchLabel" in value) ||
    typeof value.switchLabel !== "string"
  )
    return;
  const description = "description" in value ? value.description : undefined;
  const color = "color" in value ? value.color : undefined;
  if (description !== undefined && typeof description !== "string") return;
  if (color !== undefined && typeof color !== "string") return;
  // The snapshot carries only the head; options and actions wait for the owning island.
  return { currentId: value.currentId, label: value.label, icon: value.icon, switchLabel: value.switchLabel, description, color };
}

/**
 * The page's menu for the phone bar: the live one while the page's island runs, else the server's snapshot, whose
 * links work and whose actions wait for the island.
 */
export function readPageMenu(): PageMenu | undefined {
  if (typeof window === "undefined") return;
  const current = window.__cloudWorkspaceNavigation;
  if (current?.owner.isConnected) return current.menu;
  const owner = document.querySelector<HTMLScriptElement>("script[data-cloud-workspace-navigation]");
  if (!owner) return;
  try {
    const value: unknown = JSON.parse(owner.textContent ?? "");
    if (!value || typeof value !== "object" || !("menu" in value)) return;
    const menu = value.menu;
    if (!menu || typeof menu !== "object" || !("label" in menu) || typeof menu.label !== "string") return;
    if (!("items" in menu) || !validItems(menu.items)) return;
    const items = menu.items.map((item) => ({ ...item, disabled: item.disabled || Boolean(item.action && !item.href) }));
    return { label: menu.label, items, run: () => undefined };
  } catch {
    return;
  }
}

/** Calls `listener` when the page's menu changes or leaves; it makes none of the navigation's entries. */
export function observePageMenu(listener: () => void) {
  window.addEventListener(menuEvent, listener);
  return () => window.removeEventListener(menuEvent, listener);
}

export function readWorkspaceNavigation(): WorkspaceNavigationState | undefined {
  if (typeof window === "undefined") return;
  const current = window.__cloudWorkspaceNavigation;
  if (current?.owner.isConnected) return current;
  const owner = document.querySelector<HTMLScriptElement>("script[data-cloud-workspace-navigation]");
  if (!owner) return;
  try {
    const value: unknown = JSON.parse(owner.textContent ?? "");
    if (!value || typeof value !== "object" || !("items" in value) || !validItems(value.items)) return;
    // SSR links work before the app island loads; action and disclosure handlers are not yet available,
    // so the owner's folds only set where the local disclosure starts.
    const links = (items: readonly NavigationItem[]): NavigationItem[] =>
      items.map((item) => ({
        ...item,
        disabled: item.disabled || Boolean(item.action && !item.href),
        ...(item.href ? { action: undefined } : {}),
        ...(item.expanded !== undefined ? { expanded: undefined, defaultExpanded: item.expanded } : {}),
        ...(item.children ? { children: links(item.children) } : {}),
        ...(item.actions ? { actions: links(item.actions) } : {}),
        // Inline actions only run actions, so each waits for the owner.
        ...(item.inlineActions ? { inlineActions: item.inlineActions.map((action) => ({ ...action, disabled: true })) } : {}),
      }));
    const items = links(value.items);
    const switcher = "switcher" in value ? readSwitcher(value.switcher) : undefined;
    return {
      owner,
      label: "label" in value && typeof value.label === "string" ? value.label : "",
      navigation: createNavigation({ items: () => items, ...(switcher ? { switcher: () => switcher } : {}) }),
    };
  } catch {
    return;
  }
}

export function observeWorkspaceNavigation(listener: () => void) {
  window.addEventListener(changedEvent, listener);
  setListeners((count) => count + 1);
  let done = false;
  // a second call (two cleanups of one owner) leaves the count as it is
  return () => {
    if (done) return;
    done = true;
    window.removeEventListener(changedEvent, listener);
    setListeners((count) => count - 1);
  };
}
