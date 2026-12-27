import { coveredForEscape, inFrontOf } from "../../internal/open-layers";

/**
 * What of the calendar can stand over each other: the window for something new, the card of an entry or the list of a day,
 * and something that a finger or the mouse carries. Escape closes only what came last. `open-layers.ts` knows the order of
 * everything that opened on the page, so a second calendar and the questions of the page count as well.
 */
export const isInFront = (layer: Element): boolean =>
  !coveredForEscape(layer) && ![...document.querySelectorAll(".k2-tcal-window:popover-open")].some((other) => inFrontOf(layer, other));

/** The title in the window for something new. While that window is open, the focus goes back into it from everything above. */
export const titleOfNew = (root: Element): HTMLElement | undefined =>
  root.querySelector<HTMLElement>(".k2-tcal-window .k2-tcal-new-title") ?? undefined;
