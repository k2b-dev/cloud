/** The columns (`k2-scroll`) whose search or filters a person changes now (filter-hold.ts). */
const used = new WeakSet<Element>();

export const setSearchUsed = (column: Element, on: boolean) => {
  if (on) used.add(column);
  else used.delete(column);
};

/**
 * How far the column stands past the search's own place. `view`: where the column begins on the screen, because a line
 * above it, such as the count, may go or come with the answer. `chosen`: the offset a person scrolled the column to. `kept`: a person changed a word or a filter there, so the room
 * above the search stays. The word and the filters themselves do not tell: a page may show them before it asks the server.
 */
type Place = { past: number; view: number; chosen: number; kept: boolean };
/** A search in use whose pane goes away. */
let handed: ({ name: string } & Place) | undefined;

/** The same pane before and after the answer of the server: its page and its name. */
const nameOf = (column: Element) => `${location.pathname}\n${column.closest("[data-k2-column]")?.getAttribute("aria-label") ?? ""}`;

/**
 * A page swap replaces a pane by the same one with the server's answer in it, all in one task. The search that somebody
 * uses hands its place to the new one.
 */
export const handSearch = (column: Element, place: Place) => {
  const mine = { name: nameOf(column), ...place };
  handed = mine;
  setTimeout(() => {
    if (handed === mine) handed = undefined;
  });
};

/** The place the pane before this one handed over. */
export const takeSearch = (column: Element): Place | undefined => {
  if (handed?.name !== nameOf(column)) return undefined;
  const place = handed;
  handed = undefined;
  return place;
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
