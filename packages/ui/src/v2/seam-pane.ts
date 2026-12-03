/**
 * Which pane a seam's grip of the server's markup says and moves, for `attachWorkspace` before the page is live and for
 * its live grip after (attach-live.tsx), so both say the same width. The same choice as `Pane.Split` (layout.tsx).
 */

/** A pane with a width a grip may move and no `narrow` of its own: a grip between two of them moves both (#5387). */
export const pairable = (pane: Element | null | undefined): pane is HTMLElement =>
  pane instanceof HTMLElement && pane.dataset.k2WidthDefault !== undefined && pane.style.getPropertyValue("--k2-pane-narrow") === "";

/** The first of two panes with widths at the seam; else the pane after it with a width, else the one before. */
export const seamPane = (seam: Element): HTMLElement | undefined => {
  const before = seam.previousElementSibling;
  const after = seam.nextElementSibling;
  if (pairable(before) && pairable(after)) return before;
  const pane = after?.matches(".k2-pane[data-width]") ? after : before?.matches(".k2-pane[data-width]") ? before : undefined;
  return pane instanceof HTMLElement ? pane : undefined;
};
