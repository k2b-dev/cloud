import type { MenuEntry, MenuItem } from "./menu";

// A menu in columns (`Menu columns`): what only such a menu needs, in a chunk of its own that it loads as it is made,
// so a page with plain menus does not carry it.

/** Hands `set` the window's width now and after every resize, until the returned function stops it. */
export const followRoom = (set: (width: number) => void) => {
  const resized = () => set(window.innerWidth);
  resized();
  window.addEventListener("resize", resized);
  return () => window.removeEventListener("resize", resized);
};

/** How many columns of sections a window of `width` px has room for: 196 px each, 8 apart, inside 8 px and its edge. */
export const columnsIn = (width: number) => Math.floor((width - 16 - 18 + 8) / 204);

/**
 * A menu in columns holds only sections: entries that stand on their own (a bar's folded buttons, deeds between
 * lines) become a section without a heading, and the lines between sections give way to the rows' line.
 */
export const inSections = (entries: readonly MenuEntry[]): MenuEntry[] => {
  const out: MenuEntry[] = [];
  let loose: MenuItem[] = [];
  const close = () => {
    if (loose.length) out.push({ title: "", items: loose });
    loose = [];
  };
  for (const entry of entries) {
    if (entry === "separator") close();
    else if ("title" in entry) {
      close();
      out.push(entry);
    } else loose.push(entry);
  }
  close();
  return out;
};

/**
 * In a menu of columns, Left and Right move to the entry at the same place in the section beside (the nearest one
 * where that section is shorter); an entry that opens a submenu keeps the arrow for its submenu. Right to left turns
 * them round. Up and Down stay with core: they walk the entries in their order.
 */
export const acrossColumns = (event: KeyboardEvent) => {
  if ((event.key !== "ArrowLeft" && event.key !== "ArrowRight") || event.altKey || event.ctrlKey || event.metaKey) return;
  const entry = event.target instanceof Element ? event.target.closest<HTMLElement>(".k2-mi") : null;
  const group = entry?.closest<HTMLElement>(".k2-mgroup");
  const menu = group?.parentElement;
  if (!entry || !group || !menu || entry.getAttribute("aria-haspopup") === "menu") return;
  const groups = [...menu.querySelectorAll<HTMLElement>(":scope > .k2-mgroup")];
  const forward = (event.key === "ArrowRight") !== (getComputedStyle(menu).direction === "rtl");
  const beside = groups[groups.indexOf(group) + (forward ? 1 : -1)];
  if (!beside) return;
  const entries = (of: HTMLElement) => [...of.querySelectorAll<HTMLElement>(".k2-mi")].filter((each) => each.closest(".k2-mgroup") === of);
  // the place in the section beside, by every entry; a disabled one gives way to the next one that can be chosen, else
  // the one before
  const at = entries(group).indexOf(entry);
  const there = entries(beside);
  const open = (each: HTMLElement) => each.getAttribute("aria-disabled") !== "true";
  const place = Math.min(at, there.length - 1);
  const target = there.slice(place).find(open) ?? there.slice(0, place).reverse().find(open);
  if (!target) return;
  event.preventDefault();
  target.focus();
};
