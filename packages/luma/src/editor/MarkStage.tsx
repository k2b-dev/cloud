import { onCleanup, Show } from "solid-js";
import type { Point } from "../state";
import { drag } from "./drag";
import { ownDrag } from "./gestures";
import { MarkFrame } from "./MarkFrame";
import { useModel } from "./model";
import { TextField } from "./TextField";

/** How far beside a line a person may press, in pixels: a finger is less exact than a mouse. */
const reachOf = (event: PointerEvent) => (event.pointerType === "touch" ? 22 : 10);

/**
 * Where marks are drawn: as large as the picture, so that beside it a drag still moves the photo. No part of `@k2b/ui/v2`
 * draws on a picture.
 */
export const MarkStage = (props: { stage: () => HTMLElement }) => {
  const { marking, picture, place, session, view } = useModel();
  const pointOf = (event: PointerEvent): Point => {
    const box = props.stage().getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const hitBy = (event: PointerEvent) => marking.at(place.onPhoto(pointOf(event)), reachOf(event));
  /** Without its part on the photo, the focus goes back to the photo, so that the next key still counts here. */
  const returnFocus = (element: HTMLElement) =>
    onCleanup(() => document.activeElement === element && props.stage().focus({ preventScroll: true }));

  /** With the tool for text, every click writes: in the text that is there, or in a new one. */
  const writeOn = (event: PointerEvent) => {
    const hit = hitBy(event);
    if (hit?.tool !== "text") marking.writeAt(place.share(pointOf(event)));
    else if (hit.id !== marking.writing()?.id) marking.write(hit);
  };

  const press = drag((event) => {
    const idle = { move: () => {}, end: () => {}, cancel: () => {}, click: () => {} };
    const tool = marking.tool();
    const isText = tool === "text";
    const isWriting = marking.writing() !== undefined;
    if (isWriting && !isText) marking.close();
    if (tool === "hand") {
      const hit = hitBy(event);
      if (!isWriting) props.stage().focus({ preventScroll: true });
      let [x, y] = [0, 0];
      return {
        ...idle,
        move: (dx, dy) => {
          view.pan(dx - x, dy - y);
          [x, y] = [dx, dy];
        },
        click: () => {
          if (isWriting) return;
          if (hit) marking.hold(hit.id);
          else marking.release();
        },
      };
    }
    if (isWriting && !isText) return idle;
    // An open field keeps the focus until the next one opens, so that no key gets lost and a phone keeps its keyboard.
    if (!marking.writing()) props.stage().focus({ preventScroll: true });
    const from = place.share(pointOf(event));
    const hit = hitBy(event);
    const click = () => {
      if (isText) writeOn(event);
      else if (hit) marking.hold(hit.id);
      else marking.release();
    };
    if (isText && !hit) return { ...idle, click };
    const move = isText && hit ? marking.move(hit) : undefined;
    const draw = marking.draw(tool, from);
    return {
      move: (dx, dy, event) => {
        if (move) {
          marking.finish();
          return move(dx, dy);
        }
        // The browser reports several places of a fast pen at once.
        const all = event.getCoalescedEvents?.() ?? [];
        draw((all.length ? all : [event]).map((event) => place.share(pointOf(event))));
      },
      end: session.settle,
      cancel: session.cancel,
      click,
    };
  });
  const box = () => {
    const { x, y, zoom } = view.view();
    const { width, height } = picture();
    return { width: `${width * zoom}px`, height: `${height * zoom}px`, transform: `translate(${x}px, ${y}px)` };
  };
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a place to draw for the pointer; the keyboard places marks from the stage and the tools */}
      <div
        class="luma-marks"
        data-tool={marking.tool()}
        style={box()}
        onPointerDown={press}
        // The press has already set the focus, and a field for text that it opened keeps it.
        onMouseDown={(event) => event.preventDefault()}
        {...{ [ownDrag]: "" }}
      />
      <Show when={marking.held()}>{(mark) => <MarkFrame mark={mark()} hitBy={hitBy} writeOn={writeOn} returnFocus={returnFocus} />}</Show>
      <Show when={marking.writing()}>{(mark) => <TextField mark={mark()} returnFocus={returnFocus} />}</Show>
    </>
  );
};
