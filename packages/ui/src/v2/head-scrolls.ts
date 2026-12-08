import { createContext } from "solid-js";
import type { Action } from "./types";

/**
 * A pane whose head scrolls away with its column (`Pane headScrolls`) tells its head so: a `RecordHead` then draws its
 * line over the pane's top as well, with the pane's way back where the pane shows one.
 */
export type HeadScrolls = { back: () => Action | undefined };

export const HeadScrollsContext = createContext<HeadScrolls>();
