/**
 * Close the context drawer or sheet containing `element` after a choice succeeds.
 * Pass the pressed button or a ref inside the pane. A column standing beside its main pane stays put.
 */
export function closeSide(element: Element): void {
  element.closest("[data-k2-side]")?.querySelector<HTMLButtonElement>(":scope > [data-k2-side-close]")?.click();
}
