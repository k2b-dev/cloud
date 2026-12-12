/**
 * The rows of a v2 `List` that the keyboard walks (`keys`, `selection`, `onExpandedChange`), read from the page as they
 * stand, for `treegridStep`: the children of a closed row are not drawn, so the rows in view are the rows to walk.
 */
import type { TreegridRow } from "./treegrid";

/**
 * Each row with its value (`data-value`), its level (`data-level`, 1 without), the nearest row above it at a lower level
 * as its parent, and whether it opens (`aria-expanded`). Rows without a value are skipped.
 */
export const listRows = (rows: Iterable<Pick<HTMLElement, "dataset" | "getAttribute">>): TreegridRow[] => {
  const out: TreegridRow[] = [];
  const above: TreegridRow[] = [];
  for (const row of rows) {
    const key = row.dataset.value;
    if (key === undefined) continue;
    const level = Number(row.dataset.level) || 1;
    while (above.length > 0 && above[above.length - 1]!.level >= level) above.pop();
    const expanded = row.getAttribute("aria-expanded");
    const item: TreegridRow = {
      key,
      level,
      parent: above[above.length - 1]?.key ?? null,
      branch: expanded !== null,
      expanded: expanded === "true",
    };
    out.push(item);
    above.push(item);
  }
  return out;
};
