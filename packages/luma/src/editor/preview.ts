import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { LumaError, type LumaErrorCode } from "../error";
import { outputSize } from "../geometry";
import { drawPreview, type Photo, sharpenPreview } from "../photo";
import type { EditState } from "../state";

/**
 * While something moves, a picture has at most this many pixels, so that it follows the pointer. Where drawing still takes
 * longer than two frames of the screen, it gets half as many, down to a limit at which a person still sees the effect. The
 * last picture has every pixel that the screen shows.
 */
const mostMoving = 1_000_000;
const leastMoving = 250_000;
const twoFrames = 33;

export type Drawing = {
  photo: Photo;
  canvas: HTMLCanvasElement;
  state: () => EditState;
  /** Long edge in pixels of the screen. */
  edge: () => number;
  format?: () => string | undefined;
  /** Whether the state is still on its way, such as during a drag. */
  moving?: () => boolean;
  /** Whether the canvas shows a crop, for which the photo may have to be read once more. */
  sharpen?: () => boolean;
};

/**
 * Keeps a canvas up to date. States on their way are drawn once for each frame of the screen, always the newest one, so
 * none is drawn that nobody would see. A finished edit is drawn at once and exactly: a page in the background has no
 * frames, and its canvas must not show an older state than the one that is saved.
 */
export const createPreview = ({ photo, canvas, state, edge, format, moving = () => false, sharpen = () => false }: Drawing) => {
  const [failure, setFailure] = createSignal<LumaErrorCode>();
  /** Why a crop could not be read once more; the preview then has fewer pixels than the saved photo. */
  const [coarse, setCoarse] = createSignal<LumaErrorCode>();
  let frame = 0;
  let movingPixels = mostMoving;
  let movingBefore = false;
  onCleanup(() => cancelAnimationFrame(frame));

  const draw = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    untrack(() => {
      const next = state();
      const { width, height } = outputSize(photo, next, edge());
      const isMoving = moving();
      const factor = isMoving ? Math.min(1, Math.sqrt(movingPixels / (width * height))) : 1;
      const start = performance.now();
      try {
        drawPreview(photo, next, canvas, { maxEdge: Math.max(1, Math.round(Math.max(width, height) * factor)), format: format?.() });
        setFailure(undefined);
      } catch (error) {
        if (!(error instanceof LumaError)) throw error;
        setFailure(error.code);
      }
      // The first picture of a size also places the photo, so it says nothing about the next ones.
      if (isMoving && movingBefore && performance.now() - start > twoFrames) {
        movingPixels = Math.max(leastMoving, movingPixels / 2);
        movingBefore = false;
      } else movingBefore = isMoving;
    });
  };
  createEffect(
    on([state, edge, () => format?.(), moving], () => {
      if (!moving()) draw();
      else if (!frame) frame = requestAnimationFrame(draw);
    }),
  );

  const crop = createMemo(() => {
    if (!sharpen() || moving()) return undefined;
    const { crop, rotation, straighten, flipX, flipY } = state();
    return JSON.stringify([edge(), crop, rotation, straighten, flipX, flipY]);
  });
  let open = true;
  onCleanup(() => {
    open = false;
  });
  createEffect(
    on(crop, (crop) => {
      if (crop === undefined) return;
      setCoarse(undefined);
      sharpenPreview(photo, state(), { maxEdge: edge() }).then(
        (sharper) => {
          if (sharper && open) draw();
        },
        (error: unknown) => {
          if (!(error instanceof LumaError)) throw error;
          if (open) setCoarse(error.code);
        },
      );
    }),
  );

  return { failure, coarse, draw };
};
export type Preview = ReturnType<typeof createPreview>;
