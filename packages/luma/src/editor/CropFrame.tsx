import { createSignal, For, Show } from "solid-js";
import { type Crop, type CropHandle, moveCrop, resizeCrop } from "../crop";
import { outputSize } from "../geometry";
import { drag } from "./drag";
import { ownDrag } from "./gestures";
import { useMessages } from "./messages";
import { useModel } from "./model";

const corners = ["nw", "ne", "sw", "se"] as const satisfies readonly CropHandle[];
const edges = ["n", "e", "s", "w"] as const satisfies readonly CropHandle[];
/** Share of the photo that an arrow key moves the crop by. */
const keyStep = 0.01;

/**
 * The frame of the crop over the whole photo. Its handles keep their size on the screen, however far the photo is zoomed.
 * No part of `@k2b/ui/v2` stands on a picture and moves with it.
 */
export const CropFrame = () => {
  const t = useMessages();
  const { photo, session, turned, view } = useModel();
  const [active, setActive] = createSignal(false);
  const crop = () => session.state().crop;
  const size = () => outputSize(photo, session.state());
  const box = () => {
    const { x, y, zoom } = view.view();
    const width = turned().width * zoom;
    const height = turned().height * zoom;
    return {
      transform: `translate(${x + crop().x * width}px, ${y + crop().y * height}px)`,
      width: `${crop().width * width}px`,
      height: `${crop().height * height}px`,
    };
  };

  /** A handle changes the size; without one, the whole crop moves. */
  const changed = (start: Crop, dx: number, dy: number, handle?: CropHandle): Crop =>
    handle ? resizeCrop(start, turned(), session.state().aspect, handle, dx, dy) : moveCrop(start, dx, dy);
  const dragging = (handle?: CropHandle) =>
    drag(() => {
      const start = crop();
      const { width, height } = turned();
      const { zoom } = view.view();
      setActive(true);
      return {
        move: (dx, dy) =>
          session.follow((state) => ({ ...state, crop: changed(start, dx / (width * zoom), dy / (height * zoom), handle) })),
        end: () => {
          setActive(false);
          session.settle();
        },
        cancel: () => {
          setActive(false);
          session.cancel();
        },
      };
    });
  const keys = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key] ?? [0, 0];
    if (!dx && !dy) return;
    event.preventDefault();
    session.follow((state) => ({
      ...state,
      crop: changed(state.crop, dx! * keyStep, dy! * keyStep, event.shiftKey ? "se" : undefined),
    }));
  };

  return (
    <div class="luma-crop" data-active={active() ? "" : undefined} style={box()} {...{ [ownDrag]: "" }}>
      <button
        type="button"
        class="luma-crop-move"
        aria-label={t().cropFrame}
        aria-description={`${size().width} × ${size().height} px`}
        onPointerDown={dragging()}
        onKeyDown={keys}
        // All the steps of a key that is held are one edit.
        onKeyUp={session.settle}
        onBlur={session.settle}
      />
      <For each={session.state().aspect === "free" ? [...edges, ...corners] : corners}>
        {(handle) => <div class="luma-crop-handle" data-handle={handle} onPointerDown={dragging(handle)} />}
      </For>
      <Show when={active()}>
        <span class="luma-tag">
          {size().width} × {size().height} px
        </span>
      </Show>
    </div>
  );
};
