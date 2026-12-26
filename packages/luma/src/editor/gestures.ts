import { onCleanup, onMount } from "solid-js";
import type { Point } from "../state";
import { isMouseWheel } from "../viewport";
import type { EditorModel } from "./model";

/** Marks what stands on the stage and has a drag of its own, such as the frame of the crop. */
export const ownDrag = "data-luma-drag";
const isOwn = (target: EventTarget | null) => target instanceof Element && target.closest(`[${ownDrag}]`) !== null;

/**
 * Moving and zooming the photo: drag, two fingers, wheel, trackpad and double click. The space bar and the middle button
 * move it everywhere, also over the crop.
 */
export const createGestures = (stage: () => HTMLElement, { view }: EditorModel) => {
  const pointers = new Map<number, Point>();
  let space = false;
  let panning = false;

  onMount(() => {
    const element = stage();
    const at = (event: MouseEvent): Point => {
      const box = element.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const pair = () => {
      const [a, b] = [...pointers.values()];
      return a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) } : undefined;
    };
    const down = (event: PointerEvent) => {
      const everywhere = space || event.button === 1;
      if (event.pointerType === "mouse" && event.button !== 0 && !everywhere) return;
      pointers.set(event.pointerId, at(event));
      // The second finger means the photo, not the part of the crop below it.
      if (pointers.size === 2) event.stopPropagation();
      panning = pointers.size === 1 && (everywhere || !isOwn(event.target));
      if (!panning) return;
      if (everywhere) {
        event.stopPropagation();
        event.preventDefault();
      }
      element.setPointerCapture(event.pointerId);
      element.dataset.panning = "";
    };
    const move = (event: PointerEvent) => {
      const before = pointers.get(event.pointerId);
      if (!before) return;
      const two = pair();
      const now = at(event);
      pointers.set(event.pointerId, now);
      const next = pair();
      if (two && next) {
        event.stopPropagation();
        view.pan(next.x - two.x, next.y - two.y);
        view.zoomAt((view.view().zoom * next.apart) / two.apart, next);
      } else if (panning) view.pan(now.x - before.x, now.y - before.y);
    };
    const up = (event: PointerEvent) => {
      pointers.delete(event.pointerId);
      // The finger that stays after two of them goes on moving the photo.
      panning = pointers.size > 0;
      if (!panning) delete element.dataset.panning;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const { zoom } = view.view();
      if (event.ctrlKey || event.metaKey) view.zoomAt(zoom * Math.exp(-event.deltaY / 120), at(event));
      else if (isMouseWheel(event)) view.zoomAt(zoom * (event.deltaY < 0 ? 1.12 : 1 / 1.12), at(event));
      else view.pan(-event.deltaX, -event.deltaY);
    };
    const doubleClick = (event: MouseEvent) => {
      if (isOwn(event.target)) return;
      if (view.fits()) view.zoomTo(1, at(event));
      else view.fit();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== " ") return;
      // In the field for text, it writes.
      if (event.target instanceof HTMLInputElement) return;
      const onStage = event.target instanceof Node && (element.contains(event.target) || event.target === document.body);
      space = event.type === "keydown" && onStage;
      if (space) event.preventDefault();
      element.toggleAttribute("data-space", space);
    };
    const release = () => {
      space = false;
      element.removeAttribute("data-space");
    };

    // Before the parts on the stage, so that a second finger and the space bar come first.
    element.addEventListener("pointerdown", down, true);
    element.addEventListener("pointermove", move, true);
    element.addEventListener("pointerup", up, true);
    element.addEventListener("pointercancel", up, true);
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("dblclick", doubleClick);
    document.addEventListener("keydown", key);
    document.addEventListener("keyup", key);
    window.addEventListener("blur", release);
    onCleanup(() => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("keyup", key);
      window.removeEventListener("blur", release);
    });
  });
};
