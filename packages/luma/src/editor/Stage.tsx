import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { outputSize, type Section } from "../geometry";
import { previewEdge } from "../photo";
import { neutralAdjustments } from "../state";
import { CropFrame } from "./CropFrame";
import { Divider } from "./Divider";
import { createGestures } from "./gestures";
import { MarkStage } from "./MarkStage";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { Picture } from "./Picture";
import type { Preview } from "./preview";

/** So long after the last step of a zoom or a move, the picture is drawn with exactly the pixels that the screen shows. */
const viewRests = 120;
const step = 48;
const largeStep = 240;

/** The place where the photo lies. Everything else stands over it. */
export const Stage = (props: { onPreview: (preview: Preview) => void }) => {
  const t = useMessages();
  const model = useModel();
  const { photo, session, view } = model;
  let stage!: HTMLDivElement;
  createGestures(() => stage, model);

  /** The view as it was when it last came to rest. */
  const [rested, setRested] = createSignal(view.view());
  createEffect(() => {
    const next = view.view();
    const timer = setTimeout(() => setRested(next), viewRests);
    onCleanup(() => clearTimeout(timer));
  });
  const edge = createMemo(() => {
    const { width, height } = model.picture();
    const long = Math.max(width, height);
    // A photo that fits is drawn at once, also when a crop or the place changed. While a person zooms, it waits.
    return Math.max(1, Math.min(long, Math.ceil(long * (view.untouched() ? view.view() : rested()).zoom * view.screen())));
  });
  /** What the place shows of a photo that has more pixels at this zoom than one copy for the preview. */
  const section = createMemo(
    (): Section | undefined => {
      if (view.untouched() || edge() <= previewEdge(photo, model.shown()) * 1.05) return undefined;
      const { zoom, x, y } = rested();
      const picture = model.picture();
      const drawn = outputSize(photo, model.shown(), edge());
      // From one whole pixel to another, so that at 100 % each pixel of the photo has exactly one on the screen.
      const side = (at: number, place: number, length: number, pixels: number) => {
        const from = Math.max(0, Math.floor((-at / (length * zoom)) * pixels));
        const to = Math.min(pixels, Math.ceil(((place - at) / (length * zoom)) * pixels));
        return { from: from / pixels, length: (to - from) / pixels };
      };
      const across = side(x, view.area().width, picture.width, drawn.width);
      const down = side(y, view.area().height, picture.height, drawn.height);
      if (across.length <= 0 || down.length <= 0) return undefined;
      return { x: across.from, y: down.from, width: across.length, height: down.length };
    },
    undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  const box = () => {
    const { x, y, zoom } = view.view();
    const { width, height } = model.picture();
    // On whole pixels of the screen, because the browser would mix neighboring ones otherwise.
    const place = (at: number) => Math.round(at * view.screen()) / view.screen();
    return { width: `${width * zoom}px`, height: `${height * zoom}px`, transform: `translate(${place(x)}px, ${place(y)}px)` };
  };
  /** Both halves of a comparison ask for the same pixels, so that they differ only in what the person changed. */
  const sharpen = () => model.area() !== "crop";
  const photoBefore = () => ({ ...model.shown(), adjustments: neutralAdjustments, look: "original" as const, marks: [] });

  const keys = (event: KeyboardEvent) => {
    if (event.target !== stage || event.ctrlKey || event.metaKey || event.altKey) return;
    const [dx, dy] = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key] ?? [0, 0];
    if (!dx && !dy) return;
    event.preventDefault();
    const by = event.shiftKey ? largeStep : step;
    view.pan(dx! * by, dy! * by);
  };

  return (
    <div
      ref={stage}
      class="luma-stage"
      role="group"
      aria-label={model.area() === "mark" ? t().canvasForMarks : t().canvas}
      tabindex="0"
      onKeyDown={keys}
    >
      <Show when={view.measured()}>
        <div class="luma-picture" role="img" aria-label={t().preview} style={box()}>
          <Picture
            photo={photo}
            state={model.shown}
            edge={edge}
            section={section}
            format={model.output.format}
            moving={session.moving}
            sharpen={sharpen}
            ref={props.onPreview}
          />
          <Show when={model.before() || model.split() !== undefined}>
            <div class="luma-before" style={{ "clip-path": model.before() ? "none" : `inset(0 ${(1 - (model.split() ?? 0)) * 100}% 0 0)` }}>
              <Picture
                photo={photo}
                state={photoBefore}
                edge={edge}
                section={section}
                format={model.output.format}
                moving={session.moving}
                sharpen={sharpen}
              />
            </div>
          </Show>
        </div>
        <Show when={model.before()}>
          <span class="luma-tag luma-tag-before" style={{ transform: box().transform }}>
            {t().before}
          </span>
        </Show>
        <Show when={model.area() === "crop"}>
          <CropFrame />
        </Show>
        <Show when={model.area() === "mark"}>
          <MarkStage stage={() => stage} />
        </Show>
        {/* Above the place to draw, which would take every drag from the grip of the line. */}
        <Show when={model.split() !== undefined && !model.before()}>
          <Divider />
        </Show>
      </Show>
    </div>
  );
};
