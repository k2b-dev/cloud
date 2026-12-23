import { createEffect } from "solid-js";
import type { DropdownItem } from "../actions/Dropdown";
import type { MenuEntry } from "../v2/menu";

const warned = new WeakSet<object>();

/** One menu level, including disabled actions. A submenu is one action and choices are values. */
export function watchMenuGroups(owner: object, read: () => readonly (DropdownItem | MenuEntry)[]) {
  createEffect(() => {
    if (warned.has(owner)) return;
    let count = 0;
    for (const entry of read()) {
      if (entry === "separator" || ("choice" in entry && entry.choice !== undefined)) continue;
      if ("label" in entry) {
        if (!("checked" in entry && entry.checked !== undefined)) count++;
      } else {
        if ("title" in entry ? entry.title : entry.sectionLabel) return;
        count += entry.items.filter((item) => !("choice" in item || "checked" in item)).length;
      }
    }
    if (count > 7) {
      warned.add(owner);
      console.warn(`Menu: group these ${count} actions and name each group after the first.`);
    }
  });
}
