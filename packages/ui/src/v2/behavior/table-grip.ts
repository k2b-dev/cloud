/**
 * A dragged column can grow only by the room the flexible column can give up. Read the rendered head
 * to account for selection, menus, hidden columns and the current pane width in both SSR attachment and islands.
 */
export const measureColumnGrip = (head: Element, scroller: Element, limit = Infinity) => {
  const now = head.getBoundingClientRect().width;
  if (!now) return undefined;
  const rest = head.parentElement?.querySelector<HTMLElement>("th[data-rest-min]");
  const room = rest ? Math.max(0, rest.getBoundingClientRect().width - Number(rest.dataset.restMin)) : Infinity;
  return { now, max: Math.min(scroller.clientWidth, limit, Math.floor(now + room)) };
};
