/**
 * Calls `gone` as soon as `element` has left the page or no longer shows, before the browser paints that; returns the
 * function that stops watching. For what stands beside a control only as long as a person sees it, such as its tip.
 *
 * Its own size alone does not tell in time. Where another ResizeObserver's reaction takes the element away, the browser
 * skips this one: a delivery goes on only to elements deeper than the ones it just reported, and a removed element lies
 * nowhere. The news would come a frame late, and the browser reports "ResizeObserver loop completed with undelivered
 * notifications" (#6766). Such a reaction changes the page, and a MutationObserver hears that before the delivery goes on.
 * The size is still needed where only the window's size hides the element.
 */
export const watchGone = (element: HTMLElement, gone: () => void): (() => void) =>
  watchShowing([element], () => {
    if (!element.getClientRects().length) gone();
  });

/** Calls `look` whenever one of `elements` may have begun or ceased to show, as early as `watchGone` needs it. */
export const watchShowing = (elements: readonly [HTMLElement, ...HTMLElement[]], look: () => void): (() => void) => {
  const sized = new ResizeObserver(look);
  for (const element of elements) sized.observe(element);
  const changed = new MutationObserver(look);
  changed.observe(elements[0].ownerDocument, { subtree: true, childList: true, attributes: true });
  return () => {
    sized.disconnect();
    changed.disconnect();
  };
};
