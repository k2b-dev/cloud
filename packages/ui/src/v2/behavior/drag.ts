/**
 * One press that moves something, such as a handle of a colour wheel: followed from the press until it lifts, by the one
 * pointer that began it. ui-sdk's `bindDrag` follows the pointer.
 */
import { bindDrag } from "@ui-sdk/core";

/** Whether a press starts a drag: the main button, and the first finger. */
export const startsDrag = (event: PointerEvent) => event.button === 0 && event.isPrimary && !event.defaultPrevented;

/**
 * Follows the press. `onEnd` runs once: when it lifts, when the browser takes the pointer away, or with `escaped` when
 * Escape takes the drag back (which then goes no further, so a panel around it stays open). Returns what stops following
 * without a word.
 */
export const followDrag = (
  element: HTMLElement,
  press: PointerEvent,
  options: { onMove: (x: number, y: number) => void; onEnd: (escaped: boolean) => void },
) =>
  bindDrag(element, press, {
    cancelOnEscape: true,
    onMove: ({ x, y }) => options.onMove(x, y),
    onEnd: (event, canceled) => options.onEnd(canceled && event.type !== "pointercancel"),
  });
