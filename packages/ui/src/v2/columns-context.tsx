import { type Accessor, createContext, type JSX } from "solid-js";

/**
 * A column of the workspace and what it needs at least: its minimum, or 400 px for a column without a width; a detail
 * says so, since the workspace counts it once, open or closed. A context column beside a single main column (`away`)
 * needs no room: where there is none beside, it stands under the main column.
 */
export type Column = { readonly need: number; readonly detail: boolean; readonly away?: boolean };
/**
 * The columns of a workspace register here: the panes at its top, alone or side by side in a `Pane.Split`. The split
 * at the top also learns what stands in the place of a declared detail while none is open.
 */
/** What stands in a declared detail's place while none is open. */
export type DetailEmpty = { icon: string; text: string; hero?: JSX.Element };
export type Columns = { register: (column: Column) => void; empty: () => DetailEmpty | undefined };
export const ColumnsContext = createContext<Columns | undefined>();

/**
 * A split inside a column tells that column what its panes need beside each other (a list beside a main column), so
 * the column asks the workspace for that much, not for 400 px. A detail in it counts nothing: its room is the
 * workspace's declared `detail`, open or closed.
 */
export const InnerContext = createContext<(need: Accessor<number>) => void>();

/**
 * What stands over the page (a dialog, a popover's panel) is no column of the workspace behind it: a pane or a split in
 * it asks that workspace for no room. Solid's context passes through a portal, so the overlay ends it here.
 */
export const OverPage = (props: { children: JSX.Element }) => (
  <ColumnsContext.Provider value={undefined}>
    <InnerContext.Provider value={undefined}>{props.children}</InnerContext.Provider>
  </ColumnsContext.Provider>
);

/**
 * A sidebar the person may put away (`Workspace collapsible`) tells the `Nav` in it: the first Nav (`claim`) carries
 * the button that puts it away at the end of its title row, and the head's button then only brings it back. The claim
 * gives back its release, for when that Nav goes; a later Nav then claims it.
 */
export type SidebarAway = { collapsible: () => boolean; controls: string; claim: () => (() => void) | undefined };
export const SidebarAwayContext = createContext<SidebarAway>();
