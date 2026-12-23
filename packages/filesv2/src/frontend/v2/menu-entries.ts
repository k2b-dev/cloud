import type { DropdownItem } from "@k2b/ui";
import type { MenuEntry } from "@k2b/ui/v2";

/** The entries of a right-click menu, as a menu button takes them: the same words, signs and order in both. */
export const menuEntries = (items: readonly DropdownItem[]): MenuEntry[] =>
  items.flatMap((item): MenuEntry[] => {
    if ("items" in item && item.items) return ["separator", ...menuEntries(item.items), "separator"];
    if (!("action" in item) || !item.action) return [];
    return [
      {
        label: item.label,
        icon: item.icon?.replace("ti ti-", ""),
        danger: "variant" in item && item.variant === "danger",
        disabled: item.disabled,
        onClick: item.action,
      },
    ];
  });
