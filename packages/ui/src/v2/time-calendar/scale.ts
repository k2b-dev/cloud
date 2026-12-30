import type { Point } from "./zoom";

/**
 * How large an element shows compared with its layout. Another view comes in a little smaller or larger, and so can a
 * dialog around the calendar. The browser names places as they show, and the views count in px of the layout.
 */
export const scaleOf = (element: HTMLElement, box: DOMRect = element.getBoundingClientRect()): number =>
  // The browser rounds the width of the layout.
  Math.abs(box.width - element.offsetWidth) < 1 ? 1 : box.width / element.offsetWidth;

/** A point of the window in px of the layout, counted from where the upper left corner of the element shows. */
export const laidOut = (element: HTMLElement, { x, y }: Point): Point => {
  const box = element.getBoundingClientRect();
  const scale = scaleOf(element, box);
  return { x: box.left + (x - box.left) / scale, y: box.top + (y - box.top) / scale };
};

/** Where something that shows in the window stands inside of `layer`, in px of the layout, for a style there. */
export const placeIn = (layer: HTMLElement, shown: DOMRect): DOMRect => {
  const box = layer.getBoundingClientRect();
  const scale = scaleOf(layer, box);
  const [left, top] = [(shown.left - box.left) / scale - layer.clientLeft, (shown.top - box.top) / scale - layer.clientTop];
  return new DOMRect(left, top, shown.width / scale, shown.height / scale);
};

/** The other way round: where a piece of the layout shows, which is counted from that corner as well. */
export const shownAt = (element: HTMLElement, piece: DOMRect): DOMRect => {
  const box = element.getBoundingClientRect();
  const scale = scaleOf(element, box);
  if (scale === 1) return piece;
  const [left, top] = [box.left + (piece.left - box.left) * scale, box.top + (piece.top - box.top) * scale];
  return new DOMRect(left, top, piece.width * scale, piece.height * scale);
};
