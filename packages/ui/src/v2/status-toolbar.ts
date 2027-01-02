import { type Accessor, createContext, type JSX, onCleanup, useContext } from "solid-js";

/** The bar stands in `Pane filters`, right above its list, also without a search. */
export const ListFiltersContext = createContext(false);

/**
 * A FilterBar with its own search line, or any in `Pane filters`, as it tells its pane: the pane stands it in the column, right above the table or
 * the list, where it scrolls away while nothing is set.
 */
export type StatusSearch = {
  /** What the bar renders: the pane finds it among the parts of its status by this, the same on the server. */
  box: Accessor<JSX.Element>;
  /** The bar stays in view: a word or a filter is set, or somebody uses it (filter-hold.ts). */
  held: Accessor<boolean>;
  /** Its statements stand in its own line (no `statements="below"`): the head above it has the block's height and no line. */
  block: Accessor<boolean>;
};

/**
 * A toolbar in a pane's status, as it counts itself in: `quiet` while it holds nothing set (a FilterBar without a
 * filter); `filter` for a FilterBar, which beside a StatusRow ends that row while it is quiet. A filter bar with its
 * own search line (`search`) leaves the head: it stands above the table, also when another toolbar shares the status. A
 * bar of only what is set (`ownRow`) stays below the head, in the page's own row.
 */
export type StatusToolbar = {
  quiet: () => boolean;
  filter?: boolean;
  ownRow?: () => boolean;
  /** It holds a search field: the StatusRow of its pane keeps a row of its own under the head. */
  field?: () => boolean;
  search?: () => StatusSearch | undefined;
};

/**
 * A pane learns that its status holds a toolbar of its list (a `StatusRow` or a `FilterBar`), not the line of state of
 * an open entry: only a toolbar joins the pane's head as one block. Each toolbar counts itself in while it is made and
 * out when it goes, so the server and the first render agree and a status that changes is read again. A quiet toolbar
 * (no filter set) stands in the head's own row, so the head takes one row until a filter is set.
 */
export const StatusToolbarContext = createContext<(change: (list: readonly StatusToolbar[]) => readonly StatusToolbar[]) => void>();

/** Called by a toolbar while it is made: in a pane's status, the head and this toolbar become one block. */
export const useStatusToolbar = (self: StatusToolbar = { quiet: () => false }) => {
  const count = useContext(StatusToolbarContext);
  if (!count) return;
  count((list) => [...list, self]);
  onCleanup(() => count((list) => list.filter((entry) => entry !== self)));
};
