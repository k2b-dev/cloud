import { type AppWorkspaceSidebarSwitcherProps, createNavigation, type NavigationItem } from "@k2b/ui";
import {
  type HostedMenu,
  hostedMenus,
  type MenuEntry,
  type NavGroup,
  type NavItem,
  type NavSearch,
  type NavTree,
  type NavTreeNode,
  type OnNavigate,
} from "@k2b/ui/v2";
import { type Accessor, createMemo, getOwner, onMount, runWithOwner } from "solid-js";
import { useShellData } from "./shell-data";
import WorkspaceNavigationProvider from "./WorkspaceNavigationProvider";
import { holdsCurrent, type PageMenu } from "./workspace-navigation";

type V2Navigation = {
  items: NavigationItem[];
  /** The entry's own way to open in place, by its link as written (a tap in the menu hands the same `href` on). */
  navigate: Map<string, OnNavigate>;
  /** What an entry without a link does, by its id. */
  click: Map<string, () => void>;
};

/**
 * The entries of a v2 `Nav` as the shell's navigation:
 * - each group with a name becomes a section; the deeds of its "…" follow its entries;
 * - an entry `nested` stands under the entry before it, always open and without a toggle, as the sidebar shows it;
 * - a folding entry (`items`) folds the same way, open while it holds the open entry;
 * - an entry's own "…" (`menu`) becomes its row's menu;
 * - a tree (`tree`) keeps its loaded places: a place with children folds them, its own link first, open on the way to
 *   the open place;
 * - symbols, counts, the open one and "something new" carry over.
 * Deeds are found by id (`click`), links by their address as written (`navigate`).
 */
/**
 * A menu's entries as deeds of a row, a section or the page's menu: links stay links, the rest run their onClick (a
 * choice its onChoose), found by id in `click`; a submenu is left out, the sidebar keeps it.
 */
const menuDeeds = (click: Map<string, () => void>) => {
  const deeds = (entries: readonly MenuEntry[], prefix: string): NavigationItem[] =>
    entries.flatMap((entry, index): NavigationItem[] => {
      if (entry === "separator") return [];
      if ("title" in entry) {
        const section = entry;
        return deeds(
          section.items.map((item) => ({
            ...item,
            onClick: section.onChoose ? () => section.onChoose?.(item.value ?? item.label) : item.onClick,
          })),
          `${prefix}:${index}`,
        );
      }
      if (entry.items) return [];
      const id = `${prefix}:${index}`;
      const common = {
        id,
        label: entry.label,
        ...(entry.icon ? { icon: `ti ti-${entry.icon}` } : {}),
        ...(entry.disabled || (entry.href === undefined && !entry.onClick) ? { disabled: true } : {}),
      };
      if (entry.href !== undefined) return [{ ...common, href: entry.href }];
      const run = entry.onClick;
      if (run) click.set(id, () => void run());
      return [{ ...common, action: id }];
    });
  return deeds;
};

const fromNav = (groups: readonly NavGroup[], foot: readonly NavItem[]): V2Navigation => {
  const navigate = new Map<string, OnNavigate>();
  const click = new Map<string, () => void>();
  const deeds = menuDeeds(click);
  const entry = (item: NavItem, id: string): NavigationItem => {
    const common = {
      id,
      label: item.label,
      // the whole name where the words alone do not say it, such as an admin section named like another entry
      ...(item.spokenLabel ? { spokenLabel: item.spokenLabel } : {}),
      ...(item.hint ? { description: item.hint } : {}),
      ...(item.icon ? { icon: `ti ti-${item.icon}` } : {}),
      ...(item.count !== undefined ? { badge: item.count } : {}),
      ...(item.current ? { active: true } : {}),
      // the old menu has no running state: work that runs is no unread mail, so it marks nothing there
      ...(item.dot && item.dot !== "running" ? { unread: true } : {}),
      ...(item.menu ? { actions: deeds(item.menu, `${id}:menu`) } : {}),
    };
    if (item.items) {
      // a fold: its entries one level in, behind a toggle, open while it holds the open entry
      const children = rows(item.items, id);
      return { ...common, children, defaultExpanded: children.some(holdsCurrent) };
    }
    if (item.href !== undefined) {
      if (item.onNavigate) navigate.set(item.href, item.onNavigate);
      return { ...common, href: item.href, ...(item.onNavigate ? { navigation: "enhanced" as const } : {}) };
    }
    if (item.onClick) click.set(id, item.onClick);
    return { ...common, action: id, ...(item.onClick ? {} : { disabled: true }) };
  };
  const rows = (items: readonly NavItem[], prefix: string): NavigationItem[] => {
    const top: { item: NavigationItem; children: NavigationItem[] }[] = [];
    items.forEach((item, index) => {
      const row = entry(item, item.href ?? `${prefix}:${index}`);
      const parent = top.at(-1);
      if (item.nested && parent) parent.children.push(row);
      else top.push({ item: row, children: [] });
    });
    // nested entries stay open and have no toggle, as the sidebar always shows them
    return top.map(({ item, children }) => (children.length === 0 ? item : { ...item, children, disclosure: false as const }));
  };
  const place = (tree: NavTree, node: NavTreeNode): NavigationItem => {
    const id = node.href ?? `tree:${node.key}`;
    const common = {
      id,
      label: node.label,
      ...(node.icon ? { icon: `ti ti-${node.icon}` } : {}),
      ...(node.count !== undefined ? { badge: node.count } : {}),
      ...(node.key === tree.current ? { active: true } : {}),
      ...(node.dot ? { unread: true } : {}),
      ...(node.menu ? { actions: deeds(node.menu, `${id}:menu`) } : {}),
    };
    const self: NavigationItem =
      node.href !== undefined
        ? (() => {
            if (node.onNavigate) navigate.set(node.href, node.onNavigate);
            return { ...common, href: node.href, ...(node.onNavigate ? { navigation: "enhanced" as const } : {}) };
          })()
        : { ...common, action: id, disabled: true };
    const loaded = node.children ?? [];
    if (loaded.length === 0) return self;
    const children = [...(node.href !== undefined ? [{ ...self, id: `${id}:self` }] : []), ...loaded.map((child) => place(tree, child))];
    const { active: _active, ...fold } = common;
    return { ...fold, children, defaultExpanded: children.some(holdsCurrent) };
  };
  const items = groups.flatMap((group, index): NavigationItem[] => {
    const own = group.action?.items ? deeds(group.action.items, `group:${index}:menu`) : [];
    const entries = group.tree === undefined ? rows(group.items, `${index}`) : group.tree.items.map((node) => place(group.tree, node));
    const children = [...entries, ...own];
    return group.label ? [{ id: `group:${index}`, label: group.label, section: true, children }] : children;
  });
  return { items: [...items, ...rows(foot, "foot")], navigate, click };
};

/**
 * The entries the page carries for a menu opened before the island runs: as many as a long v2 list renders on the
 * server before it windows the rest (#4211), so the page's weight does not grow with the navigation.
 */
const SNAPSHOT_ENTRIES = 40;

export type V2WorkspaceNavigationProps = {
  /** The name of the menu, such as the open mailbox. */
  label: string;
  /** The same groups the page's v2 `Nav` shows. */
  groups: readonly NavGroup[];
  /** The same entries the `Nav` shows at its foot. */
  foot?: readonly NavItem[];
  /**
   * The container the page works in, such as a base or a notebook, with the others to switch to: the phone menu shows
   * it above the entries, as the sidebar of the page shows its switcher.
   */
  switcher?: Accessor<AppWorkspaceSidebarSwitcherProps>;
  /**
   * The page's menu "…" of its head (`Menu hosted`, with the same label and entries). On the phone the shell's bar
   * shows it beside its search and the head lets it go, so the head's start keeps the room for its views; on a wide
   * screen it stays in the head.
   */
  menu?: { label: string; items: readonly MenuEntry[] };
  /**
   * The page's search, as its `Nav` shows it among its `actions` (Cloud's search with the app as its scope). The phone
   * bar uses its onClick when there is no visible search field, so the menu leaves it out there; for a signed-out visitor
   * of a public page, whose bar has none, it heads the menu's entries.
   */
  search?: NavItem;
  /**
   * The search under the name of the page's `Nav` (`Nav search`), which narrows the groups. The phone menu shows its
   * field above the entries. Pass the groups as the search leaves them, as the `Nav` gets them.
   */
  filter?: NavSearch;
};

/** The island an element stands in (the nearest one: an island inside another is its own), or the page outside any. */
const islandOf = (element: Element): Element => element.closest("solid-island, solid-client") ?? element.ownerDocument.body;

/** The hosted "…" of the page's own island; one in an island nested in it belongs to that island, not to the page. */
export const islandMenu = (menus: readonly HostedMenu[], island: Element | undefined): HostedMenu | undefined =>
  island ? menus.find((menu) => islandOf(menu.trigger) === island) : undefined;

/**
 * A v2 page's sidebar in the shell's phone menu. On the phone a v2 `Workspace` puts its sidebar away; with this beside
 * it, the phone bar's title becomes the menu "Name ⌄" and lists the same entries, and a tap opens each entry the way
 * the sidebar does (in place through its `onNavigate`, else as a page). Render it once, inside the app's island, with
 * the data of its `Nav`.
 *
 * The page carries the first 40 entries (and the way to the open one) for a menu opened before the island is alive;
 * the island gives the menu all of them once it runs. Outside an island the menu keeps those 40.
 */
export default function V2WorkspaceNavigation(props: V2WorkspaceNavigationProps) {
  // the tree is made when the menu first reads it, not when the island mounts: a base with a thousand tables costs a
  // page whose phone menu never opens nothing
  const owner = getOwner();
  // signed out (no profile in the shell's data, on the server and in the browser alike): the bar has no search
  const signedOut = !useShellData()?.profile;
  const groups = (): readonly NavGroup[] => (props.search && signedOut ? [{ items: [props.search] }, ...props.groups] : props.groups);
  let made: Accessor<V2Navigation> | undefined;
  const tree = () => {
    made ??=
      runWithOwner(owner, () => createMemo(() => fromNav(groups(), props.foot ?? []))) ?? (() => fromNav(groups(), props.foot ?? []));
    return made();
  };
  const navigation = createNavigation({
    items: () => tree().items,
    switcher: props.switcher,
    onNavigate: (event) => {
      const open = tree().navigate.get(event.href);
      return open ? open(event) : event.fallback();
    },
    onAction: (action) => tree().click.get(action)?.(),
  });
  // the page's island, once this navigation is the one the shell shows: only a hosted "…" of it opens from the bar
  let island: Element | undefined;
  // the page's menu is a few entries: made with the page, apart from the navigation's tree, which waits for its menu
  const menu = createMemo((): PageMenu | undefined => {
    const own = props.menu;
    if (!own) return;
    const click = new Map<string, () => void>();
    const items = menuDeeds(click)(own.items, "page");
    // the head's hosted "…" itself opens from the bar, with every entry as the head holds it
    const open = (anchor: HTMLElement) => {
      return islandMenu(hostedMenus(), island)?.open(anchor);
    };
    return { label: own.label, items, open, run: (action) => click.get(action)?.() };
  });
  const provided = (
    <WorkspaceNavigationProvider
      navigation={navigation}
      label={props.label}
      entries={SNAPSHOT_ENTRIES}
      menu={menu}
      filter={() => props.filter}
    />
  );
  // after the provider's own mount, which tells the shell which navigation it shows
  onMount(() => {
    const shown = window.__cloudWorkspaceNavigation;
    if (shown?.navigation === navigation) {
      island = islandOf(shown.owner);
      if (!signedOut) {
        shown.openSearch = () => {
          const open = props.search?.onClick;
          if (!open) return false;
          open();
          return true;
        };
      }
    }
  });
  return provided;
}
