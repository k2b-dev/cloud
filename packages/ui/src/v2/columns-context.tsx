import { type Accessor, createContext, type JSX } from "solid-js";
import type { NavItem, NavProps } from "./components";
import type { RailWords } from "./rail-messages";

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
export type DetailEmpty = { text: string; hero?: JSX.Element; widen?: boolean };
export type Columns = { register: (column: Column) => void; empty: () => DetailEmpty | undefined };
export const ColumnsContext = createContext<Columns | undefined>();

/**
 * A split inside a column tells that column what its panes need beside each other (a list beside a main column), so
 * the column asks the workspace for that much, not for 400 px. A detail in it counts nothing: its room is the
 * workspace's declared `detail`, open or closed. The column answers with where the split tells it what it renders (its
 * box, and its rule's `<style>` before it while there is one): the column then knows, on the server and in the browser
 * alike, whether the split is all it holds (`data-split-only`). A structural selector cannot ask it: the island build
 * turns `:first-child`, `:last-child` and `+` into `:has()` and `:nth-child(… of …)`, which restyle the whole page on
 * every change (shell-restyle.browser.test).
 */
export type HostedSplit = { box: unknown; styled: Accessor<unknown> };
export const InnerContext = createContext<(need: Accessor<number>) => (split: HostedSplit) => unknown>();

/**
 * What a record's own head (`RecordHead`) tells its pane, on the server as in the browser: it stands first in the column,
 * and the heads beside it take the height of its tabs. `row`: whether it has content for the white row under it, always
 * or only its facts, which stand there where they have no room beside the name.
 */
export type PaneHead = { tabs: Accessor<boolean>; row: Accessor<"always" | "facts" | undefined> };
export const PaneHeadContext = createContext<(head: PaneHead) => void>();

/**
 * What stands over the page (a dialog, a popover's panel) is no column of the workspace behind it: a pane or a split in
 * it asks that workspace for no room. Solid's context passes through a portal, so the overlay ends it here.
 */
export const OverPage = (props: { children: JSX.Element }) => (
  <ColumnsContext.Provider value={undefined}>
    <InnerContext.Provider value={undefined}>{props.children}</InnerContext.Provider>
  </ColumnsContext.Provider>
);

/** A fold of the sidebar, as the rail shows it. */
export type RailFold = { item: NavItem; items: readonly NavItem[]; current: boolean };
/** What a sidebar that narrows to a rail brings along (`navRail`). */
export type RailLook = {
  /** Whether everything the Nav holds has a symbol; `own`: it holds parts of the app's own (its rows, a switcher). */
  fits: (nav: NavProps, own: boolean) => boolean;
  /** What the seam says. */
  words: (locale: string) => RailWords;
  /** Narrows or opens the sidebar of a Workspace as its seam asks. */
  collapse: (workspace: HTMLElement, collapsed: boolean) => void;
  /** A fold's symbol with its menu. */
  fold: (props: RailFold) => JSX.Element;
};
/** Each Nav of a sidebar tells its Workspace what it holds, and learns the rail the Workspace asks for. */
export type Rail = { look: Accessor<RailLook | undefined>; claim: (nav: NavProps, own: Accessor<unknown>) => () => void };
export const RailContext = createContext<Rail>();
