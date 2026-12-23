import { type Accessor, createContext, createSignal } from "solid-js";
import type { MenuEntry, MenuItem } from "./menu";
import type { Action } from "./types";

/** What a `StatusRow` shows while entries are chosen (its `selection`). */
export type StatusSelection = {
  count: string;
  actions: readonly Action[];
  clear: Action;
  /** Group the actions that currently do not fit. Keep their handlers and disabled state. */
  menu?: (folded: readonly MenuItem[]) => readonly MenuEntry[];
};

/**
 * The floating bars of one pane: never two at once. While the pane's `UnsavedBar` shows, it is the one bar, and the
 * pane's `SelectionBar` hands what is chosen to the pane's `StatusRow` (internal).
 */
export type PaneFloat = {
  /** Whether an `UnsavedBar` of the pane shows now. */
  unsaved: Accessor<boolean>;
  /** The `UnsavedBar` shows from now on until the returned function is called. */
  holdUnsaved: () => () => void;
  /** What the `SelectionBar` hands to the status row while it gives way. */
  selection: Accessor<StatusSelection | undefined>;
  /** The `SelectionBar` gives way with `selection` until the returned function is called. */
  offer: (selection: Accessor<StatusSelection | undefined>) => () => void;
};

export const PaneFloatContext = createContext<PaneFloat>();

/** The one place of the floating bars of a pane. */
export const createPaneFloat = (): PaneFloat => {
  const [held, setHeld] = createSignal(0);
  const [offered, setOffered] = createSignal<Accessor<StatusSelection | undefined>>();
  return {
    unsaved: () => held() > 0,
    holdUnsaved: () => {
      setHeld((count) => count + 1);
      return () => setHeld((count) => count - 1);
    },
    selection: () => offered()?.(),
    offer: (selection) => {
      setOffered(() => selection);
      return () => setOffered((now) => (now === selection ? undefined : now));
    },
  };
};
