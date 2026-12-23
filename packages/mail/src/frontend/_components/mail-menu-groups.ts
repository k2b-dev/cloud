import type { DropdownItem, DropdownSection } from "@k2b/ui";

/**
 * Permissions, the kind of message and the state of a draft decide which groups remain. The first group stands without
 * its title, unless the menu puts another part before it (`follows`).
 */
export function mailMenuGroups(entries: readonly DropdownItem[], options: { follows?: boolean } = {}): DropdownItem[] {
  const ordinary: DropdownItem[] = [];
  const danger: DropdownSection["items"][number][] = [];
  let count = 0;
  for (const entry of entries) {
    const section = "items" in entry ? entry : undefined;
    const items = ("items" in entry ? entry.items : [entry]).filter((item) => {
      count++;
      if (item.variant !== "danger") return true;
      danger.push(item);
      return false;
    });
    if (!items.length) continue;
    if (section && (section.layout || ((options.follows || ordinary.length) && section.sectionLabel))) ordinary.push({ ...section, items });
    else ordinary.push(...items);
  }
  const menu =
    count > 7 ? ordinary : ordinary.flatMap<DropdownItem>((entry) => ("items" in entry && !entry.layout ? entry.items : [entry]));
  if (danger.length) menu.push({ items: danger });
  return menu;
}
