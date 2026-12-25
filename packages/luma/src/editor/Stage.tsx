import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { neutralAdjustments } from "../state";
import { CropFrame } from "./CropFrame";
import { Divider } from "./Divider";
import { createGestures } from "./gestures";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { Picture } from "./Picture";
import type { Preview } from "./preview";

/** After the last step of a zoom, the picture is drawn once more with exactly the pixels that the screen shows. */
const zoomSettles = 120;
const step = 40;

/** The place where the photo lies. Everything else stands over it. */
export const Stage = (props: { onPreview: (preview: Preview) => void }) => {
  const t = useMessages();
  const model = useModel();
  const { photo, session, view } = model;
  let stage!: HTMLDivElement;
  createGestures(() => stage, model);

  const [zoom, setZoom] = createSignal(1);
  createEffect(() => {
    const next = view.view().zoom;
    const timer = setTimeout(() => setZoom(next), zoomSettles);
    onCleanup(() => clearTimeout(timer));
  });
  const edge = createMemo(() => {
    const { width, height } = model.picture();
    const long = Math.max(width, height);
    // A photo that fits is drawn at once, also when a crop or the place changed. While a person zooms, it waits.
    return Math.max(1, Math.min(long, Math.ceil(long * (view.untouched() ? view.view().zoom : zoom()) * view.screen())));
  });
  const box = () => {
    const { x, y, zoom } = view.view();
    const { width, height } = model.picture();
    return { width: `${width * zoom}px`, height: `${height * zoom}px`, transform: `translate(${x}px, ${y}px)` };
  };
  const photoBefore = () => ({ ...model.shown(), adjustments: neutralAdjustments, look: "original" as const });

  const keys = (event: KeyboardEvent) => {
    if (event.target !== stage || event.ctrlKey || event.metaKey || event.altKey) return;
    const [dx, dy] = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key] ?? [0, 0];
    if (!dx && !dy) return;
    event.preventDefault();
    view.pan(dx!, dy!);
  };

  return (
    <div ref={stage} class="luma-stage" role="group" aria-label={t().canvas} tabindex="0" onKeyDown={keys}>
      <Show when={view.measured()}>
        <div class="luma-picture" role="img" aria-label={t().preview} style={box()}>
          <Picture
            photo={photo}
            state={model.shown}
            edge={edge}
            format={model.format}
            moving={session.moving}
            sharpen={() => model.area() !== "crop"}
            ref={props.onPreview}
          />
          <Show when={model.before() || model.split() !== undefined}>
            <div class="luma-before" style={{ "clip-path": model.before() ? "none" : `inset(0 ${(1 - (model.split() ?? 0)) * 100}% 0 0)` }}>
              <Picture photo={photo} state={photoBefore} edge={edge} format={model.format} moving={session.moving} />
            </div>
          </Show>
        </div>
        <Show when={model.split() !== undefined && !model.before()}>
          <Divider />
        </Show>
        <Show when={model.before()}>
          <span class="luma-tag luma-tag-before" style={{ transform: box().transform }}>
            {t().before}
          </span>
        </Show>
        <Show when={model.area() === "crop"}>
          <CropFrame />
        </Show>
      </Show>
    </div>
  );
};
