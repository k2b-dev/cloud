import { createContext, onCleanup, useContext } from "solid-js";

/**
 * A toolbar in a pane's status, as it counts itself in: `quiet` while it holds nothing set (a FilterBar without a
 * filter); `filter` for a FilterBar, which beside a StatusRow ends that row while it is quiet. A filter
 * with its own search line stays below the head even when another toolbar shares the status.
 */
export type StatusToolbar = { quiet: () => boolean; filter?: boolean; ownRow?: () => boolean };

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
