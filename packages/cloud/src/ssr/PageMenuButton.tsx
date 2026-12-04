import { captureScroll, documentNavigate, type EnhancedNavigateOptions, navigate, restoreScroll } from "@k2b/ssr/nav";
import { Dropdown, type DropdownAction, type DropdownChoice, type DropdownItem, type DropdownSection, useLocale } from "@k2b/ui";
import type { MenuEntry, MenuItem, OnNavigate } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount } from "solid-js";
import { platformMessages } from "./platform-messages";
import { observePageMenu, type PageMenu, readPageMenu } from "./workspace-navigation";

/** The page's entries as the dropdown's: links stay links, the rest run the page's action. */
export const pageMenuEntries = (menu: PageMenu | undefined): DropdownAction[] =>
  (menu?.items ?? []).map((item) => {
    const common = { label: item.label, ...(item.icon ? { icon: item.icon } : {}), ...(item.disabled ? { disabled: true } : {}) };
    if (item.href !== undefined) return { ...common, href: item.href };
    const action = item.action;
    return { ...common, action: () => (action ? menu?.run(action) : undefined) };
  });

type Row = DropdownAction | DropdownChoice;

/** Opens a link entry in place through its own `onNavigate`, as a plain click on it in the head's menu does. */
const inPlace = (href: string, open: OnNavigate) => () => {
  const url = new URL(href, window.location.href);
  const scrollSnapshot = captureScroll();
  const go = (next: string, replace: boolean, options: EnhancedNavigateOptions) =>
    navigate(next, { ...options, replace, scroll: options.scroll ?? "top", scrollSnapshot: options.scrollSnapshot ?? scrollSnapshot });
  void Promise.resolve(
    open({
      event: new MouseEvent("click"),
      href,
      url,
      replace: false,
      scroll: "top",
      push: (next = url.href, options = {}) => go(next, false, options),
      replaceWith: (next = url.href, options = {}) => go(next, true, options),
      fallback: (next = url.href) => documentNavigate(next),
      scrollSnapshot,
      captureScroll,
      restoreScroll,
    }),
  ).catch(() => documentNavigate(url.href));
};

/** One entry of the head's menu as a row: its deed, its link (opened in place where it says how) or its tick. */
const rowOf = (item: MenuItem): Row => {
  const common = {
    label: item.label,
    ...(item.icon ? { icon: `ti ti-${item.icon}` } : {}),
    ...(item.description ? { description: item.description } : {}),
    ...(item.danger ? { variant: "danger" as const } : {}),
  };
  // a panel (such as a date picker) waits for the head's own menu: the bar's rows cannot hold one
  if (item.disabled || item.panel) return { ...common, disabled: true };
  const run = () => void item.onClick?.();
  if (item.checked !== undefined) return { ...common, choice: "checkbox", checked: item.checked, action: run };
  if (item.href !== undefined)
    return { ...common, href: item.href, ...(item.onNavigate ? { action: inPlace(item.href, item.onNavigate) } : {}) };
  return { ...common, action: run };
};

/** The rows of entries, one level: a submenu's and a section's entries stand in line, a choice's as its options. */
const rowsOf = (entries: readonly MenuEntry[]): Row[] =>
  entries.flatMap((entry): Row[] => {
    if (entry === "separator") return [];
    if ("title" in entry) {
      if (!entry.onChoose) return entry.items.map(rowOf);
      const section = entry;
      return section.items.map((option) => {
        const value = option.value ?? option.label;
        return {
          label: option.label,
          ...(option.icon ? { icon: `ti ti-${option.icon}` } : {}),
          choice: "radio" as const,
          checked: value === section.choice,
          action: () => section.onChoose(value),
        };
      });
    }
    return entry.items ? rowsOf(entry.items) : [rowOf(entry)];
  });

/**
 * The deeds the head folded, as the head's menu holds them: a submenu (such as "Später") and a section become a part
 * under their name, a line starts a new part.
 */
const foldedItems = (entries: readonly MenuEntry[]): DropdownSection[] => {
  const parts: DropdownSection[] = [];
  let run: MenuEntry[] = [];
  const close = () => {
    if (run.length) parts.push({ items: rowsOf(run) });
    run = [];
  };
  for (const entry of entries) {
    if (entry === "separator") close();
    else if ("title" in entry || entry.items) {
      close();
      const name = "title" in entry ? entry.title : entry.label;
      parts.push({ ...(name ? { sectionLabel: name } : {}), items: rowsOf([entry]) });
    } else run.push(entry);
  }
  close();
  return parts;
};

/**
 * The dropdown's entries: the deeds the page's head folded into its "…" first, then a line, then the page's own entries,
 * in the order the head's "…" lists them where it stands.
 */
export const pageMenuItems = (menu: PageMenu | undefined): DropdownItem[] => {
  const own = pageMenuEntries(menu);
  const folded = menu?.folded?.length ? foldedItems(menu.folded) : [];
  return folded.length ? [...folded, { items: own }] : own;
};

/**
 * The page's menu "…" in the phone bar, beside the search (the approved phone frame): the same entries as the "…" of
 * the page's head (`V2WorkspaceNavigation` `menu`), which leaves the head on the phone. The server renders the button
 * on every signed-in page; the stylesheet shows it only where the page has a menu (`data-k2-host-menu`), so the first
 * frame is final. Before the page's island runs, the menu's links work and its actions wait.
 */
export default function PageMenuButton() {
  const locale = useLocale();
  const t = () => platformMessages.resolve([locale()]).t;
  const [menu, setMenu] = createSignal<PageMenu | undefined>();
  onMount(() => {
    setMenu(readPageMenu());
    onCleanup(observePageMenu(() => setMenu(readPageMenu())));
  });
  const label = () => menu()?.label || t().pageMenu;
  return (
    <Dropdown.Root class="layout-header-page-menu" items={pageMenuItems(menu())} label={label()} position="bottom-left">
      {/* the "…" that stands for the head's hosted one: a button that folds there with the focus hands it here */}
      <Dropdown.Trigger iconOnly label={label()} data-k2-host-menu-button="">
        <i class="ti ti-dots text-base" aria-hidden="true" />
      </Dropdown.Trigger>
    </Dropdown.Root>
  );
}
