import { Dropdown, type DropdownAction, type DropdownItem, useLocale } from "@k2b/ui";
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

/**
 * The dropdown's entries: the deeds the page's head folded into its "…" first, then a line, then the page's own entries,
 * in the order the head's "…" lists them where it stands.
 */
export const pageMenuItems = (menu: PageMenu | undefined): DropdownItem[] => {
  const own = pageMenuEntries(menu);
  const folded = menu?.folded?.length ? pageMenuEntries({ ...menu, items: menu.folded }) : [];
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
      <Dropdown.Trigger iconOnly label={label()}>
        <i class="ti ti-dots text-base" aria-hidden="true" />
      </Dropdown.Trigger>
    </Dropdown.Root>
  );
}
