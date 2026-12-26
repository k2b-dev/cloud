import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, on, onMount } from "solid-js";
import { fontFamily } from "../fonts";
import { layerFrame, textLine } from "../layers";
import type { TextMark } from "../state";
import { ownDrag } from "./gestures";
import { emptyField } from "./marks";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** A phone zooms the page into a field with smaller letters. Smaller text is therefore a field of this size, made smaller. */
const leastFont = 16;
/** How far the field may reach over the place that nothing covers, so that the caret fits behind the last letter. */
const caretRoom = 4;
/** The way from a part of a line to a room of the line. Of a longer part, the start gets there. */
const wayInto = (at: number, length: number, from: number, to: number) => Math.max(from - at, Math.min(0, to - length - at));

/**
 * Text is written where it will stand, in its color and size. The `Input` of `@k2b/ui/v2` has the look of a form and one
 * size, so this field is an own one.
 */
export const TextField = (props: { mark: TextMark; returnFocus: (element: HTMLElement) => void }) => {
  const t = useMessages();
  const { marking, photo, place, session, view } = useModel();
  let input!: HTMLInputElement;
  let sample!: HTMLInputElement;
  let foot!: HTMLElement;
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
  /** Where the words stand on the stage. The field lies exactly there, so that nothing moves when it closes. */
  const words = createMemo(() => {
    const { width, height } = layerFrame(session.state(), text(), photo);
    const [corner] = text().points;
    const { x, y } = place.onStage({ x: (corner?.x ?? 0) * photo.width, y: (corner?.y ?? 0) * photo.height });
    return { x, y, width: width * place.scale(), height: height * place.scale() };
  });
  const line = createMemo(() => textLine(props.mark.font));
  const font = createMemo(() => words().height / line().height);
  // Only the view moves to where the person writes. A text that is longer than the place there scrolls in the field.
  createEffect(
    on([text, view.area, view.insets], ([, area, { top, right, bottom, left }]) => {
      const { x, y, width, height } = words();
      const dx = wayInto(x, width || emptyField(font()), left, area.width - right);
      const dy = wayInto(y, height, top, area.height - bottom);
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) view.pan(dx, dy);
    }),
  );
  const shrink = () => Math.min(1, font() / leastFont);
  /** How far below the top of the field the browser puts the letters. It rounds inside a line, so only a sample tells it. */
  const [baseline, setBaseline] = createSignal(0);
  onMount(() =>
    createEffect(() => {
      sample.style.fontFamily = fontFamily(props.mark.font);
      sample.style.setProperty("--line", String(line().height));
      sample.style.fontSize = `${font() / shrink()}px`;
      setBaseline((foot.getBoundingClientRect().bottom - sample.getBoundingClientRect().top) * shrink());
    }),
  );
  const box = () => {
    const { x, y, width } = words();
    // The picture lies on whole pixels of the screen, and the browser puts a line of letters on one as well.
    const { x: left, y: top } = view.view();
    const stands = view.onPixel(y - top + view.onPixel(top) + line().baseline * font());
    const starts = x - left + view.onPixel(left);
    const room = view.area().width - view.insets().right + caretRoom - starts;
    return {
      left: `${starts}px`,
      top: `${stands - baseline()}px`,
      width: `${Math.max(0, Math.min(room, Math.max(emptyField(font()), width + font()))) / shrink()}px`,
      "--line": line().height,
      "font-family": fontFamily(props.mark.font),
      "font-size": `${font() / shrink()}px`,
      "--shrink": shrink(),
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
    <>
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
      {/* A field like the one above, and an empty part that stands where its letters stand. */}
      <div class="luma-text-sample" aria-hidden="true">
        <input ref={sample} class="luma-text" value="x" tabindex="-1" disabled />
        <i ref={foot} />
      </div>
    </>
  );
};
