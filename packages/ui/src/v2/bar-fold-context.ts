import { type Accessor, createContext, type JSX } from "solid-js";
import type { MenuItem } from "./menu";

// A module of its own, so a `Button` reads the fold's context without bringing the menu along (v2-only.bundle.test.ts).

/**
 * What a `Bar` hands the menus of its end: the menu that takes its folded buttons (`host`), those buttons as entries,
 * and the offer of an icon-only menu to take them. Internal to `Bar`, `Menu` and `Button`.
 */
export type BarFoldHost = {
  offer: (trigger: HTMLElement) => () => void;
  host: Accessor<HTMLElement | undefined>;
  entries: Accessor<readonly MenuItem[]>;
  /** The row's own "…", for its closing × (`Button closes`) to set right before itself: "…", then ×. */
  beforeClose?: () => JSX.Element;
};
export const BarFold = createContext<BarFoldHost | undefined>();
