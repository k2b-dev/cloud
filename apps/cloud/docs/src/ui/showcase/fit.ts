/** Shares of the size a picture starts with. The first one that shows everything stays. */
const STEPS = [1, 0.84, 0.7, 0.58, 0.48, 0.4, 0.33, 0.27];

/** Whether everything drawn stands inside the box. What a scrolling part hides on purpose does not count. */
const inside = (element: Element, box: DOMRect): boolean => {
  const rect = element.getBoundingClientRect();
  // Labels for screen readers and parts that are not drawn.
  if (rect.width <= 1 || rect.height <= 1)
    return element.children.length === 0 || [...element.children].every((child) => inside(child, box));
  if (rect.left < box.left - 1 || rect.right > box.right + 1 || rect.top < box.top - 1 || rect.bottom > box.bottom + 1) return false;
  if (element instanceof HTMLInputElement && element.scrollWidth > element.clientWidth + 1) return false;
  if (element instanceof SVGElement || getComputedStyle(element).overflowX !== "visible") return true;
  return [...element.children].every((child) => inside(child, box));
};

/** Shrinks an example drawn as a small picture until nothing is cut off. The picture itself keeps its size. */
export function fitPicture(picture: HTMLElement) {
  const live = picture.querySelector<HTMLElement>(":scope > .ui-live");
  if (!live) return;
  const start = Number(getComputedStyle(live).zoom) || 1;
  const whole = picture.getBoundingClientRect();
  // A part keeps a little room above it; an open window stands at the edge on purpose.
  const room = picture.hasAttribute("data-window") ? 0 : 4;
  const box = new DOMRect(whole.x, whole.y + room, whole.width, whole.height - room);
  for (const step of STEPS) {
    live.style.zoom = String(start * step);
    if (inside(live, box)) return;
  }
  // Too long for a picture: its beginning says more than its middle.
  picture.style.alignContent = "start";
}
