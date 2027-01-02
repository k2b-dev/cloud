/** The columns (`k2-scroll`) whose search or filters a person changes now (filter-hold.ts). */
const used = new WeakSet<Element>();

export const setSearchUsed = (column: Element, on: boolean) => {
  if (on) used.add(column);
  else used.delete(column);
};

/** A search in use whose pane goes away. */
let handed: { name: string; past: number } | undefined;

/** The same pane before and after the answer of the server: its page and its name. */
const nameOf = (column: Element) => `${location.pathname}\n${column.closest("[data-k2-column]")?.getAttribute("aria-label") ?? ""}`;

/**
 * A page swap replaces a pane by the same one with the server's answer in it, all in one task. The search that somebody
 * uses hands its place to the new one: `past` is how far the column stands past the search's own place.
 */
export const handSearch = (column: Element, past: number) => {
  const mine = { name: nameOf(column), past };
  handed = mine;
  setTimeout(() => {
    if (handed === mine) handed = undefined;
  });
};

/** The place the pane before this one handed over. */
export const takeSearch = (column: Element) => {
  if (handed?.name !== nameOf(column)) return undefined;
  const { past } = handed;
  handed = undefined;
  return past;
};

/** Somebody changes the search above this list. Its rows stay where they are then, also when a place was kept for them. */
export const searchUsedAbove = (list: Element | undefined) => {
  const column = list?.closest(".k2-scroll");
  return !!column && (used.has(column) || (handed !== undefined && handed.name === nameOf(column)));
};

/** What the filters of a column (`k2-filters`) do once a windowed list below them has moved the column's offset itself. */
const followers = new WeakMap<Element, () => void>();
export const followList = (filters: Element, follow: () => void) => {
  followers.set(filters, follow);
};
/** The list at `root` has moved its rows back after something above it changed. */
export const listMoved = (root: Element) => {
  const filters = root.closest(".k2-scroll")?.querySelector(":scope > .k2-filters");
  if (filters) followers.get(filters)?.();
};
