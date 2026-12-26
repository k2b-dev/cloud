import { For, onCleanup, onMount } from "solid-js";
import { type FrameCorner, layerFrame, moveLayer, resizeLayer } from "../layers";
import type { Mark, Point } from "../state";
import { drag } from "./drag";
import { ownDrag } from "./gestures";
import { useMessages } from "./messages";
import { useModel } from "./model";

const corners: readonly FrameCorner[] = [
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: 1 },
];
/** Space between a mark and its frame, and the smallest frame, in pixels. */
const air = 6;
const least = 48;
/** How far an arrow key moves a mark, in pixels. */
const step = 8;

/** The frame of the selected mark. It keeps the size of its handles on the screen, and it is where the arrow keys work. */
export const MarkFrame = (props: {
  mark: Mark;
  hitBy: (event: PointerEvent) => Mark | undefined;
  writeOn: (event: PointerEvent) => void;
  returnFocus: (element: HTMLElement) => void;
}) => {
  const t = useMessages();
  const { marking, photo, place, session } = useModel();
  let button!: HTMLButtonElement;
  onMount(() => marking.setFrame(button));
  onCleanup(() => marking.setFrame(undefined));

  const frame = () => layerFrame(session.state(), props.mark, photo);
  const box = () => {
    const { middle, width, height, angle } = frame();
    const { x, y } = place.onStage(middle);
    const long = (length: number) => Math.max(least, length * place.scale() + 2 * air);
    return {
      width: `${long(width)}px`,
      height: `${long(height)}px`,
      transform: `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${angle}deg)`,
    };
  };
  /** A way on the stage as pixels of the photo along the sides of the frame. */
  const along = (dx: number, dy: number): Point => {
    const angle = (frame().angle * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle) / place.scale(), Math.sin(angle) / place.scale()];
    return { x: dx * cos + dy * sin, y: dy * cos - dx * sin };
  };
  const ends = { end: session.settle, cancel: session.cancel };
  const moving = drag((event) => {
    session.settle();
    const { mark } = props;
    const hit = props.hitBy(event);
    return {
      ...ends,
      move: marking.move(mark),
      // A press inside a large frame may mean another mark there.
      click: () => {
        const other = hit?.id === mark.id ? undefined : hit;
        if (mark.tool === "text" && !other) marking.write(mark);
        else if (marking.tool() === "text") props.writeOn(event);
        else if (other) marking.hold(other.id);
        else button.focus({ preventScroll: true });
      },
    };
  });
  const resizing = (corner: FrameCorner) =>
    drag(() => {
      session.settle();
      const { mark } = props;
      return {
        ...ends,
        move: (dx, dy, { shiftKey }) => {
          const by = along(dx, dy);
          marking.follow(mark, (mark, state) => resizeLayer(state, mark, photo, corner, by, shiftKey || mark.tool === "text"));
        },
      };
    });
  const keys = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Enter" && props.mark.tool === "text") {
      event.preventDefault();
      marking.write(props.mark);
      return;
    }
    const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key] ?? [0, 0];
    if (!dx && !dy) return;
    event.preventDefault();
    if (!event.shiftKey) {
      const way = place.way(dx!, dy!);
      return marking.nudge((mark) => moveLayer(mark, way.x, way.y));
    }
    // Text has one size, so every arrow key changes it: down and to the right makes it larger.
    const by = props.mark.tool === "text" ? along(dx! + dy!, dx! + dy!) : along(dx!, dy!);
    marking.nudge((mark, state) => resizeLayer(state, mark, photo, { x: 1, y: 1 }, by));
  };

  return (
    <div class="luma-mark-frame" style={box()} {...{ [ownDrag]: "" }}>
      <button
        ref={(element) => {
          button = element;
          props.returnFocus(element);
        }}
        type="button"
        class="luma-crop-move"
        aria-label={t().markFrame({ name: marking.nameOf(props.mark) })}
        aria-description={props.mark.tool === "text" ? t().textFrameKeys : t().markFrameKeys}
        onPointerDown={moving}
        onKeyDown={keys}
        onBlur={session.settle}
      />
      <For each={corners}>
        {(corner) => (
          <div
            class="luma-mark-corner"
            style={{ left: corner.x < 0 ? "0" : "100%", top: corner.y < 0 ? "0" : "100%", "--x": corner.x, "--y": corner.y }}
            data-falling={corner.x === corner.y ? "" : undefined}
            onPointerDown={resizing(corner)}
          />
        )}
      </For>
    </div>
  );
};
