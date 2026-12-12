/**
 * Core's placement for v2: an element beside a rectangle that is no element, such as a caret in a field of code. It
 * opens below the rectangle at its start, flips above it where there is no room below, and keeps the window's edges,
 * as every v2 popover does. No ui-sdk type crosses this module's exports.
 */
import { position } from "@ui-sdk/core";

/** A rectangle in the window's coordinates, as `getBoundingClientRect` gives it. */
export type PlaceRect = { x: number; y: number; width: number; height: number };

/**
 * Keeps `element` (fixed, in the top layer or not) below `rect` while anything moves; `rect` is read on every check, so
 * it can move. `place` checks again at once (the rectangle changed without a scroll or a resize). The returned
 * `stop` lets go.
 */
export const placeBelow = (rect: () => PlaceRect | undefined, element: HTMLElement, options: { gap: number; edge: number }) => {
  const placing = position(
    () => {
      const at = rect();
      return at ? { getBoundingClientRect: () => at } : null;
    },
    element,
    () => ({ side: "bottom", align: "start", sideOffset: options.gap, collisionPadding: options.edge }),
  );
  return { place: () => placing.place(), stop: () => placing() };
};
