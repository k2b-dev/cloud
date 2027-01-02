/**
 * Whether the page shows an element: it has a box, and with `visibilityProperty` it is not `visibility: hidden` either.
 * Safari has `checkVisibility` since 17.4; before, the boxes and the computed style answer.
 */
export const isVisible = (element: Element, options?: { visibilityProperty?: boolean }): boolean =>
  typeof element.checkVisibility === "function"
    ? element.checkVisibility(options)
    : element.getClientRects().length > 0 && (!options?.visibilityProperty || getComputedStyle(element).visibility === "visible");
