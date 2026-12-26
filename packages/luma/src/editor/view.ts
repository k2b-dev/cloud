import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { Size } from "../geometry";
import type { Point } from "../state";
import { clampView, fitView, type Insets, isSameView, type View, zoomView } from "../viewport";

const isLow = ({ height }: Size) => height < 480;

/**
 * Whether the tools stand under the photo instead of beside it. A low place, such as a phone held sideways, has no height for
 * both, so there they stand beside it as long as the width is enough for the photo as well.
 */
const isNarrow = (size: Size) => size.width <= 640 && !(isLow(size) && size.width >= 560);
const glideTime = 220;
const zoomFactor = 1.25;

/** Where the photo lies in the place that the caller gives the editor, and how large it is there. */
export const createView = (picture: () => Size) => {
  const [area, setArea] = createSignal<Size>({ width: 0, height: 0 });
  const [insets, setInsets] = createSignal<Insets>({ top: 0, right: 0, bottom: 0, left: 0 });
  const [screen, setScreen] = createSignal(1);
  const [control, setControl] = createSignal(44);
  const fit = createMemo(() => fitView(picture(), area(), insets()));
  /** The person's own view, or nothing while the photo fits its place. */
  const [own, setOwn] = createSignal<View>();
  const view = () => own() ?? fit();
  let frame = 0;
  onCleanup(() => cancelAnimationFrame(frame));

  const show = (next: View) => {
    cancelAnimationFrame(frame);
    setOwn(clampView(next, picture(), area()));
  };
  const toFit = () => {
    cancelAnimationFrame(frame);
    setOwn(undefined);
  };
  /** Moves there in a moment, so that the eye can follow. Without a target, it fits the photo. */
  const glide = (target?: View) => {
    cancelAnimationFrame(frame);
    const from = view();
    const to = target ? clampView(target, picture(), area()) : fit();
    const end = () => setOwn(target ? to : undefined);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return end();
    const start = performance.now();
    const move = () => {
      const way = (performance.now() - start) / glideTime;
      if (way >= 1) return end();
      const share = 1 - (1 - way) ** 3;
      const between = (key: keyof View) => from[key] + (to[key] - from[key]) * share;
      setOwn({ zoom: between("zoom"), x: between("x"), y: between("y") });
      frame = requestAnimationFrame(move);
    };
    frame = requestAnimationFrame(move);
  };
  const middle = (): Point => {
    const { width, height } = area();
    const { top, right, bottom, left } = insets();
    return { x: (left + width - right) / 2, y: (top + height - bottom) / 2 };
  };

  // Another picture, such as after a crop or a turn, is shown as a whole first.
  createEffect(on(picture, toFit, { defer: true }));
  createEffect(on(area, () => own() && show(view()), { defer: true }));

  return {
    area,
    view,
    /** What the tools and the bars cover at each side, with some air. */
    insets,
    /** Pixels of the screen for each pixel of the page. */
    screen,
    /** The closest whole pixel of the screen, because the browser would mix neighboring ones otherwise. */
    onPixel: (at: number) => Math.round(at * screen()) / screen(),
    /** Whether the tools stand under the photo. It follows the place of the editor, never the window. */
    narrow: () => isNarrow(area()),
    /** Whether the place has little height. */
    low: () => isLow(area()),
    /** Width of a button in the bar with the zoom, which depends on the finger or the mouse. */
    control,
    /** Width that the place has for this bar: 8 px stay free at each end, or 12 px beside the tools. */
    barRoom: () => (isNarrow(area()) ? area().width - 16 : area().width - insets().right),
    measured: () => area().width > 0,
    measure: (size: Size, room: Insets, control: number) =>
      batch(() => {
        const same = (a: Size, b: Size) => a.width === b.width && a.height === b.height;
        setArea((before) => (same(before, size) ? before : size));
        setInsets((before) => (JSON.stringify(before) === JSON.stringify(room) ? before : room));
        setScreen(window.devicePixelRatio || 1);
        setControl(control);
      }),
    /** Whether the person has not moved or zoomed the photo. */
    untouched: () => own() === undefined,
    fits: () => isSameView(view(), fit()),
    pan: (dx: number, dy: number) => show({ ...view(), x: view().x + dx, y: view().y + dy }),
    show,
    zoomAt: (zoom: number, at: Point) => show(zoomView(view(), zoom, at)),
    zoomIn: () => glide(zoomView(view(), view().zoom * zoomFactor, middle())),
    zoomOut: () => glide(zoomView(view(), view().zoom / zoomFactor, middle())),
    zoomTo: (zoom: number, at = middle()) => glide(zoomView(view(), zoom, at)),
    fit: () => glide(),
  };
};
export type EditorView = ReturnType<typeof createView>;
