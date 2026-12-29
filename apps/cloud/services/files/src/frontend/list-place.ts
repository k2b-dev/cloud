/** Names the column of the page that scrolls. */
export const LIST = "files";

/** The column that holds the entries in every form: the wide table, the rows of a phone, and the tiles. */
export const listColumn = () => document.querySelector<HTMLElement>(`[data-scroll-preserve="${LIST}"]`);

/** The ID of the entry this element belongs to; `null` outside the list. */
export const entryOf = (element: Element | null) => {
  if (!element || !listColumn()?.contains(element)) return null;
  const link = element.closest("tbody tr, [role=listitem]")?.querySelector("a[href]");
  return link?.getAttribute("href")?.match(/\/(?:files|entries)\/([0-9a-f-]{36})/)?.[1] ?? null;
};

/** The rows or tiles in sight, from the top. A folder may have drawn thousands of tiles, so the first one is looked up. */
export const entriesInSight = (): Element[] => {
  const column = listColumn();
  if (!column) return [];
  // A phone keeps the wide table beside its own rows, without a place on the screen.
  const table = [...column.querySelectorAll("tbody tr")];
  const rows = table[0]?.getClientRects().length ? table : [...column.querySelectorAll("[role=listitem]")];
  const { top, bottom } = column.getBoundingClientRect();
  let [from, to] = [0, rows.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (rows[middle]!.getBoundingClientRect().bottom <= top) from = middle + 1;
    else to = middle;
  }
  const end = rows.slice(from).findIndex((row) => row.getBoundingClientRect().top >= bottom);
  return rows.slice(from, end < 0 ? undefined : from + end);
};

/** The focus stands on no control: on the page, or on the column that keeps it for a moment (`letGo`). */
export const focusNowhere = () => {
  const { activeElement } = document;
  return !activeElement || activeElement === document.body || activeElement === listColumn();
};

/**
 * Takes the focus out of an entry that leaves with its list. When the same table shows the next list, the column keeps
 * it for that moment: a focus that falls to the page would go on to a row beside it, and take the list there.
 */
export const letGo = (sameTable: boolean) => {
  const [focused, column] = [document.activeElement, listColumn()];
  if (!(focused instanceof HTMLElement) || !column || !entryOf(focused)) return;
  if (!sameTable) return focused.blur();
  column.tabIndex = -1;
  column.addEventListener("blur", () => column.removeAttribute("tabindex"), { once: true });
  column.focus({ preventScroll: true });
  // The table looks for the lost focus in a task of its own. This is the one after it.
  setTimeout(() => setTimeout(() => document.activeElement === column && column.blur()));
};
