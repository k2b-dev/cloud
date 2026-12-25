import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, on } from "solid-js";
import { layerFrame } from "../layers";
import type { TextMark } from "../state";
import { ownDrag } from "./gestures";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** A phone zooms the page into a field with smaller letters. Smaller text is therefore a field of this size, made smaller. */
const leastFont = 16;
/** Width of an empty field, in pixels, and in letters so that its placeholder fits. */
const leastWidth = 44;
const leastLetters = 2.5;

/**
 * Text is written where it will stand, in its color and size. The `Input` of `@k2b/ui/v2` has the look of a form and one
 * size, so this field is an own one.
 */
export const TextField = (props: { mark: TextMark; returnFocus: (element: HTMLElement) => void }) => {
  const t = useMessages();
  const { marking, photo, place, session, view } = useModel();
  let input!: HTMLInputElement;
  // The next text uses the same field, so that a phone keeps its keyboard open.
  createEffect(
    on(
      () => props.mark,
      ({ text }) => {
        input.value = text;
        input.focus({ preventScroll: true });
        input.setSelectionRange(text.length, text.length);
      },
    ),
  );
  const text = () => session.state().marks.find(({ id }) => id === props.mark.id) ?? props.mark;
  const box = () => {
    const { width, height } = layerFrame(session.state(), text(), photo);
    const [corner] = props.mark.points;
    const { x, y } = place.onStage({ x: (corner?.x ?? 0) * photo.width, y: (corner?.y ?? 0) * photo.height });
    const font = (height / 1.2) * place.scale();
    const shrink = Math.min(1, font / leastFont);
    // The field stands as a whole where no tools and no bar cover the photo, so a person sees every word on its way. It moves
    // back from an edge as far as it has to, and a text that is longer than this place scrolls in it.
    const { top, right, bottom, left } = view.insets();
    const area = view.area();
    const room = area.width - left - right;
    const wide = Math.min(room, Math.max(leastWidth, leastLetters * font, width * place.scale() + font));
    return {
      left: `${Math.max(left, Math.min(x, area.width - right - wide))}px`,
      top: `${Math.max(top, Math.min(y, area.height - bottom - 1.2 * font))}px`,
      width: `${wide / shrink}px`,
      "font-size": `${font / shrink}px`,
      "--shrink": shrink,
      color: props.mark.color,
    };
  };
  const keys = (event: KeyboardEvent) => {
    // Escape is one of the keys of the editor, because a dialog around it would take that one first.
    if (isComposingKey(event) || event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    marking.close();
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
      style={box()}
      onInput={(event) => marking.type(event.currentTarget.value)}
      onKeyDown={keys}
      onBlur={() => marking.finish()}
      {...{ [ownDrag]: "" }}
    />
  );
};
