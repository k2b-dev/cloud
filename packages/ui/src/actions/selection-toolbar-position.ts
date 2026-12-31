const GAP = 8;
const EDGE = 8;

/** Where the toolbar goes for a selection box: centered on its first line, inside the viewport. */
export const selectionToolbarPosition = (
  anchor: Pick<DOMRect, "top" | "bottom" | "left" | "width">,
  toolbar: { width: number; height: number },
  viewport: { width: number; height: number; top?: number },
  placement: "above" | "below" = "above",
): { left: number; top: number; side: "above" | "below" } => {
  const left = Math.max(EDGE, Math.min(anchor.left + anchor.width / 2 - toolbar.width / 2, viewport.width - toolbar.width - EDGE));
  // A boundary scrolled above the window still leaves the window's top edge as the limit.
  const upper = Math.max(0, viewport.top ?? 0) + EDGE;
  const above = anchor.top - toolbar.height - GAP;
  const below = anchor.bottom + GAP;
  const fitsAbove = above >= upper;
  const fitsBelow = below + toolbar.height <= viewport.height - EDGE;
  // The preferred side when it fits, the other side when only that fits; never on the selected text otherwise.
  const side = placement === "below" ? (fitsBelow || !fitsAbove ? "below" : "above") : fitsAbove || !fitsBelow ? "above" : "below";
  if (side === "above") return { left, top: fitsAbove ? above : upper, side };
  return { left, top: fitsBelow ? below : Math.max(upper, viewport.height - EDGE - toolbar.height), side };
};
