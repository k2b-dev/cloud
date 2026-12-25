import { isComposingKey } from "@k2b/stdlib/browser";
import { onMount } from "solid-js";
import { layerFrame } from "../layers";
import type { TextMark } from "../state";
import { ownDrag } from "./gestures";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** A phone zooms the page into a field with smaller letters. */
const leastFont = 16;
const leastWidth = 120;

/**
 * Text is written where it will stand, in its color and size. The `Input` of `@k2b/ui/v2` has the look of a form and one
 * size, so this field is an own one.
 */
export const TextField = (props: { mark: TextMark; returnFocus: (element: HTMLElement) => void }) => {
  const t = useMessages();
  const { marking, photo, place, session, view } = useModel();
  let input!: HTMLInputElement;
  onMount(() => {
    input.focus({ preventScroll: true });
    input.select();
  });
  const text = () => session.state().marks.find(({ id }) => id === props.mark.id) ?? props.mark;
  const box = () => {
    const { width, height } = layerFrame(session.state(), text(), photo);
    const [corner] = props.mark.points;
    const { x, y } = place.onStage({ x: (corner?.x ?? 0) * photo.width, y: (corner?.y ?? 0) * photo.height });
    const real = (height / 1.2) * place.scale();
    const font = Math.max(leastFont, real);
    const { width: right, height: bottom } = view.area();
    // The field always stands on the stage as a whole. Otherwise the browser would scroll to it, and the photo with it.
    const left = Math.max(0, Math.min(x, right - leastWidth));
    return {
      left: `${left}px`,
      top: `${Math.max(0, Math.min(y, bottom - 1.2 * font))}px`,
      width: `${Math.min(right - left, Math.max(leastWidth, width * place.scale() * (font / real) + font))}px`,
      "font-size": `${font}px`,
      color: props.mark.color,
    };
  };
  const keys = (event: KeyboardEvent) => {
    if (isComposingKey(event) || (event.key !== "Enter" && event.key !== "Escape")) return;
    event.preventDefault();
    event.stopPropagation();
    marking.close(event.key === "Enter");
  };
  return (
    <input
      ref={(element) => {
        input = element;
        props.returnFocus(element);
      }}
      class="luma-text"
      aria-label={t().textField}
      placeholder={t().text}
      autocomplete="off"
      enterkeyhint="done"
      value={props.mark.text}
      style={box()}
      onInput={(event) => marking.type(event.currentTarget.value)}
      onKeyDown={keys}
      onBlur={() => marking.finish()}
      {...{ [ownDrag]: "" }}
    />
  );
};
