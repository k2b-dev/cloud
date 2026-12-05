import { Dropdown, type DropdownAction, useLocale } from "@k2b/ui";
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
 * The page's menu "…" in the phone bar, beside the search (the approved phone frame): the same entries as the "…" of
 * the page's head (`V2WorkspaceNavigation` `menu`), which leaves the head on the phone. The server renders the button
 * on every signed-in page; the stylesheet shows it only where the page has a menu (`data-k2-host-menu`), so the first
 * frame is final. Before the page's island runs, the menu's links work and its actions wait. Once it runs, a page whose
 * head's "…" is `Menu hosted` opens that very menu here (`PageMenu.open`): the head's folded deeds first, then its own
 * entries, with their submenus, ticks, choices and panels, as the head's "…" holds them on a wide screen.
 */
export default function PageMenuButton(props: {
  /** The page is built with `@k2b/ui/v2`: its head's hosted "…" may stand here (`data-k2-host-menu-button`). */
  hostsMenu?: boolean;
}) {
  const locale = useLocale();
  const t = () => platformMessages.resolve([locale()]).t;
  const [menu, setMenu] = createSignal<PageMenu | undefined>();
  onMount(() => {
    setMenu(readPageMenu());
    onCleanup(observePageMenu(() => setMenu(readPageMenu())));
  });
  const label = () => menu()?.label || t().pageMenu;
  const [open, setOpen] = createSignal(false);
  let button: HTMLElement | undefined;
  // While the page's hosted "…" is open, this button says so and names that menu; `Dropdown.Trigger` writes both
  // attributes only as its own list opens or closes, which stays closed meanwhile.
  const showHosted = (element: HTMLElement, hosted: { menu: string; closed: Promise<void> }) => {
    const own = element.getAttribute("aria-controls");
    element.setAttribute("aria-expanded", "true");
    element.setAttribute("aria-controls", hosted.menu);
    void hosted.closed.then(() => {
      element.setAttribute("aria-expanded", String(open()));
      if (own) element.setAttribute("aria-controls", own);
    });
  };
  return (
    <Dropdown.Root
      class="layout-header-page-menu"
      items={pageMenuEntries(menu())}
      label={label()}
      position="bottom-left"
      open={open()}
      onOpenChange={(next) => {
        // the page's own hosted "…" opens against this button, if the page has one; else this menu
        const hosted = next && button ? menu()?.open?.(button) : undefined;
        if (hosted && button) return showHosted(button, hosted);
        setOpen(next);
      }}
    >
      {/* the "…" that stands for the head's hosted one: the focus comes here when that leaves the head with it */}
      <Dropdown.Trigger
        iconOnly
        label={label()}
        data-k2-host-menu-button={props.hostsMenu ? "" : undefined}
        ref={(element: HTMLButtonElement) => {
          button = element;
        }}
      >
        <i class="ti ti-dots text-base" aria-hidden="true" />
      </Dropdown.Trigger>
    </Dropdown.Root>
  );
}
