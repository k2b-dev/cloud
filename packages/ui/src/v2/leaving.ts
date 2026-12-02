// What takes the focus of a part of the Workspace that leaves the screen: the sidebar as it shuts, or the sidebar's
// deeds in the head as the sidebar stands again. Nothing here loads a library, so the frame can use it at once.

/** The deeds at the top of the sidebar's first Nav, the one whose deeds the head shows while the sidebar is away. */
export const ownDeeds = (aside: Element | null | undefined) =>
  aside?.querySelector(".k2-nav")?.querySelector<HTMLElement>(":scope > .k2-nav-title > .k2-nav-primary");

/** Where a thing with a context menu keeps the way to close it (`Menu.Context` in menu.tsx). */
const closeMenu = Symbol.for("k2b.ui.v2.closeMenu");

const nameOf = (deed: Element) => deed.getAttribute("aria-label") ?? deed.textContent?.trim();

/** The same deed in the sidebar, found by its name (the order differs). */
export const counterpart = (aside: Element | null | undefined, deed: Element) =>
  [...(ownDeeds(aside)?.querySelectorAll<HTMLElement>(":scope > .k2-btn") ?? [])].find((each) => nameOf(each) === nameOf(deed));

/**
 * Call before `leaving` goes; call the result once it is gone, with what takes its focus. An open menu of it holds the
 * focus outside of it (its popup stands at the end of the page): it closes first, with its submenus, and counts as its
 * button. The menu of a thing itself (`Menu.Context`) has no button: the open thing carries the way to close it.
 */
export const takeLeave = (leaving: Element | null | undefined) => {
  // a tree's open place says aria-haspopup and aria-expanded too, and is no menu's button
  const button = leaving?.querySelector<HTMLElement>('[data-slot$="-trigger"][aria-haspopup][aria-expanded="true"]');
  button?.click();
  const thing = [...(leaving?.querySelectorAll("[data-open]") ?? [])].find((each) => Reflect.has(each, closeMenu));
  const close: unknown = thing && Reflect.get(thing, closeMenu);
  if (typeof close === "function") close();
  const menu = button ?? thing;
  const from = menu ?? (leaving?.contains(document.activeElement) ? document.activeElement : undefined);
  return (find: (from: Element) => HTMLElement | null | undefined) => {
    const target = from && find(from);
    if (!target) return;
    target.focus();
    // a menu gives its focus back once it has closed, to a button that is gone by now
    if (menu)
      requestAnimationFrame(() => {
        if ((document.activeElement ?? document.body) === document.body) target.focus();
      });
  };
};
