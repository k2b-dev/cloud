import { coveredForEscape, inFrontOf } from "../../internal/open-layers";

/** Whether someone can see and use it. What the page hides or locks takes no Escape, and takes none away from what shows. */
export const isShown = (element: Element): boolean => element.checkVisibility({ visibilityProperty: true }) && !element.closest("[inert]");

/**
 * What of the calendar can stand over each other: the window for something new, the card of an entry or the list of a day,
 * and something that a finger or the mouse carries. Escape closes only what came last. `open-layers.ts` knows the order of
 * everything that opened on the page, so a second calendar and the questions of the page count as well.
 */
export const isInFront = (layer: Element): boolean =>
  !coveredForEscape(layer) &&
  ![...document.querySelectorAll(".k2-tcal-window:popover-open")].some((other) => isShown(other) && inFrontOf(layer, other));
