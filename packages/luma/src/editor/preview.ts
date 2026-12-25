import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import { LumaError, type LumaErrorCode } from "../error";
import { outputSize, type Section, sectionPixels } from "../geometry";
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
  /** The part of the picture that the person looks at closely, when the canvas cannot have all pixels that the screen shows. */
  section?: () => Section | undefined;
  /** A canvas for this part. It lies over the other one and covers everything that the person sees. */
  detail?: () => HTMLCanvasElement | undefined;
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
export const createPreview = (drawing: Drawing) => {
  const { photo, canvas, state, edge, format, section, detail, moving = () => false, sharpen = () => false } = drawing;
  const [failure, setFailure] = createSignal<LumaErrorCode>();
  /** Why the photo could not be read once more; the preview then has fewer pixels than the saved photo. */
  const [coarse, setCoarse] = createSignal<LumaErrorCode>();
  let frame = 0;
  let movingPixels = mostMoving;
  let movingBefore = false;
  onCleanup(() => cancelAnimationFrame(frame));

  const paint = (canvas: HTMLCanvasElement, section?: Section) => {
    const next = state();
    const size = outputSize(photo, next, edge());
    const { width, height } = section ? sectionPixels(size, section) : size;
    const factor = moving() ? Math.min(1, Math.sqrt(movingPixels / (width * height))) : 1;
    const maxEdge = Math.max(1, Math.round(Math.max(size.width, size.height) * factor));
    drawPreview(photo, next, canvas, { maxEdge, section, format: format?.() });
  };
  const draw = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    untrack(() => {
      const isMoving = moving();
      const [close, over] = [section?.(), detail?.()];
      const start = performance.now();
      try {
        // On the way, nobody sees what lies below the section.
        if (!isMoving || !close || !over) paint(canvas);
        if (close && over) paint(over, close);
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
    on([state, edge, () => format?.(), moving, () => section?.(), () => detail?.()], () => {
      if (!moving()) draw();
      else if (!frame) frame = requestAnimationFrame(draw);
    }),
  );

  /** Everything that decides which pixels of the photo the person looks at. While something moves, it waits. */
  const place = createMemo((before: string | undefined): string | undefined => {
    if (moving()) return before;
    const close = section?.();
    if (!sharpen() && !close) return undefined;
    const { crop, rotation, straighten, flipX, flipY } = state();
    return JSON.stringify([edge(), sharpen(), close, crop, rotation, straighten, flipX, flipY]);
  }, undefined);
  let newest = 0;
  onCleanup(() => {
    newest = -1;
  });
  createEffect(
    on(place, (place) => {
      const run = ++newest;
      if (place === undefined) return void setCoarse(undefined);
      const [now, maxEdge, close] = [state(), edge(), section?.()];
      Promise.all([
        sharpen() && sharpenPreview(photo, now, { maxEdge }),
        close !== undefined && sharpenPreview(photo, now, { maxEdge, section: close }),
      ]).then(
        (sharper) => {
          if (newest < 0) return;
          if (sharper.some(Boolean)) draw();
          if (run === newest) setCoarse(undefined);
        },
        (error: unknown) => {
          if (!(error instanceof LumaError)) throw error;
          if (run === newest) setCoarse(error.code);
        },
      );
    }),
  );

  return { failure, coarse, draw };
};
export type Preview = ReturnType<typeof createPreview>;
