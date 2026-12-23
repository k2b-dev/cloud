import type { DropdownAction, DropdownChoice, DropdownItem } from "@k2b/ui";
import type { MenuEntry, MenuItem } from "@k2b/ui/v2";

export function fileMenu(
  titles: { share: string; moveAndCopy: string },
  main: DropdownAction[],
  share: DropdownAction[],
  move: DropdownAction[],
  pdf: DropdownAction[],
  trash: DropdownAction,
): DropdownItem[] {
  const long = main.length + share.length + move.length + pdf.length + 1 > 7;
  const group = (sectionLabel: string, items: DropdownAction[]) => (long && items.length ? [{ sectionLabel, items }] : items);
  return [...main, ...group(titles.share, share), ...group(titles.moveAndCopy, move), ...group("PDF", pdf), { items: [trash] }];
}

const action = (item: DropdownAction | DropdownChoice): MenuItem[] =>
  item.action
    ? [
        {
          label: item.label,
          icon: item.icon?.replace("ti ti-", ""),
          danger: item.variant === "danger",
          disabled: item.disabled,
          onClick: item.action,
        },
      ]
    : [];

/** Keep the same groups for a context menu and a menu button. Menu draws the line before danger. */
export const menuEntries = (items: readonly DropdownItem[]): MenuEntry[] =>
  items.flatMap((item): MenuEntry[] => {
    if (!("items" in item)) return action(item);
    const entries = item.items.flatMap(action);
    return item.sectionLabel ? [{ title: item.sectionLabel, items: entries }] : entries;
  });
