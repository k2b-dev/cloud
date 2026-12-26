import { createMemo } from "solid-js";
import { pictureMatrix, type Size, toPhoto, toPicture } from "../geometry";
import type { EditState, Point } from "../state";
import type { EditorView } from "./view";

/** The way between a place on the photo, in its own pixels, and the same place on the stage, in pixels of the page. */
export const createPlace = (photo: Size, shown: () => EditState, picture: () => Size, { view }: EditorView) => {
  const matrix = createMemo(() => pictureMatrix(photo, shown(), picture()));
  const onPhoto = (point: Point): Point => {
    const { x, y, zoom } = view();
    return toPhoto(matrix(), { x: (point.x - x) / zoom, y: (point.y - y) / zoom });
  };
  return {
    /** Size of the shown picture, in pixels of the photo. */
    picture,
    /** How many pixels of the page one pixel of the photo takes. */
    scale: () => Math.hypot(matrix().a, matrix().b) * view().zoom,
    onStage: (point: Point): Point => {
      const { x, y, zoom } = view();
      const inPicture = toPicture(matrix(), point);
      return { x: x + inPicture.x * zoom, y: y + inPicture.y * zoom };
    },
    onPhoto,
    /** As `onPhoto`, in shares of the photo, as marks have their points. */
    share: (point: Point): Point => {
      const { x, y } = onPhoto(point);
      return { x: x / photo.width, y: y / photo.height };
    },
    /** A way on the stage as shares of the photo. */
    way: (dx: number, dy: number): Point => {
      const from = onPhoto({ x: 0, y: 0 });
      const to = onPhoto({ x: dx, y: dy });
      return { x: (to.x - from.x) / photo.width, y: (to.y - from.y) / photo.height };
    },
  };
};
export type Place = ReturnType<typeof createPlace>;
