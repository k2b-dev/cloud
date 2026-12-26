import type { EditState, Point, Rotation } from "./state";

export type Size = { width: number; height: number };
/** A part of the photo in its own pixels, before any crop or rotation. */
export type Area = Size & { x: number; y: number };
export type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };

const multiply = (left: Matrix, right: Matrix): Matrix => ({
  a: left.a * right.a + left.c * right.b,
  b: left.b * right.a + left.d * right.b,
  c: left.a * right.c + left.c * right.d,
  d: left.b * right.c + left.d * right.d,
  e: left.a * right.e + left.c * right.f + left.e,
  f: left.b * right.e + left.d * right.f + left.f,
});
const scale = (x: number, y: number): Matrix => ({ a: x, b: 0, c: 0, d: y, e: 0, f: 0 });
const translate = (x: number, y: number): Matrix => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: y });
const rotate = (cos: number, sin: number): Matrix => ({ a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 });
/** Exact, so that a turned photo keeps its pixels: `Math.cos(Math.PI / 2)` is not 0. */
const quarterTurns = {
  0: rotate(1, 0),
  90: rotate(0, 1),
  180: rotate(-1, 0),
  270: rotate(0, -1),
} satisfies Record<Rotation, Matrix>;

/** Size of the photo after quarter turns, before the crop. */
export const turnedSize = (photo: Size, { rotation }: Pick<EditState, "rotation">): Size =>
  rotation === 90 || rotation === 270 ? { width: photo.height, height: photo.width } : { width: photo.width, height: photo.height };

/**
 * Size of the picture that a state gives, in pixels of the photo. `maxEdge` makes it smaller, never larger.
 */
export const outputSize = (photo: Size, state: Pick<EditState, "rotation" | "crop">, maxEdge = Infinity): Size => {
  const turned = turnedSize(photo, state);
  const width = Math.max(1, Math.round(turned.width * state.crop.width));
  const height = Math.max(1, Math.round(turned.height * state.crop.height));
  const factor = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
};

/** The largest lengths that a picture may have, in pixels. A length that is missing sets no limit. */
export type SizeLimit = Partial<Size> & { edge?: number };
/**
 * The `maxEdge` with which a picture stays inside all limits. It keeps its shape and is never enlarged, and the length
 * that limits it comes out exactly: the short side is never longer than the edge, so its rounding cannot be off by a pixel.
 */
export const fitEdge = (picture: Size, limit: SizeLimit): number => {
  const edge = Math.max(picture.width, picture.height);
  const { width = picture.width, height = picture.height } = limit;
  const factor = Math.min(1, (limit.edge ?? edge) / edge, width / picture.width, height / picture.height);
  return Math.max(1, Math.round(edge * factor));
};

/** The one way from pixels of the photo to pixels of the picture, for the photo itself, its marks and the pointer. */
export const pictureMatrix = (photo: Size, state: EditState, output: Size): Matrix => {
  const turned = turnedSize(photo, state);
  const angle = (state.straighten * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // A straightened photo is enlarged until it has no empty corners.
  const zoom = Math.max(cos + (turned.height / turned.width) * Math.abs(sin), cos + (turned.width / turned.height) * Math.abs(sin));
  return [
    scale(output.width / (turned.width * state.crop.width), output.height / (turned.height * state.crop.height)),
    translate((0.5 - state.crop.x) * turned.width, (0.5 - state.crop.y) * turned.height),
    rotate(cos, sin),
    scale(state.flipX ? -zoom : zoom, state.flipY ? -zoom : zoom),
    quarterTurns[state.rotation],
    translate(-photo.width / 2, -photo.height / 2),
  ].reduce(multiply);
};

export const toPicture = (matrix: Matrix, { x, y }: Point): Point => ({
  x: matrix.a * x + matrix.c * y + matrix.e,
  y: matrix.b * x + matrix.d * y + matrix.f,
});
export const toPhoto = (matrix: Matrix, point: Point): Point => {
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  const x = point.x - matrix.e;
  const y = point.y - matrix.f;
  return { x: (matrix.d * x - matrix.c * y) / determinant, y: (matrix.a * y - matrix.b * x) / determinant };
};

/** A part of the picture that a state gives, in shares of the picture: 0 to 1 from its left and top edge. */
export type Section = Size & Point;
/** A section in whole pixels of a picture of this size. */
export const sectionPixels = (picture: Size, { x, y, width, height }: Section): Area => {
  const left = Math.min(picture.width - 1, Math.round(x * picture.width));
  const top = Math.min(picture.height - 1, Math.round(y * picture.height));
  return {
    x: left,
    y: top,
    width: Math.max(1, Math.min(picture.width, Math.round((x + width) * picture.width)) - left),
    height: Math.max(1, Math.min(picture.height, Math.round((y + height) * picture.height)) - top),
  };
};
const everything: Section = { x: 0, y: 0, width: 1, height: 1 };

/**
 * The part of the photo that a crop, or a section of it, shows: the smallest upright area around it, whole pixels, and a
 * little more. Making a picture smaller mixes neighboring pixels, so its edge needs some of what lies outside.
 */
export const visibleArea = (photo: Size, state: EditState, section = everything): Area => {
  const picture = outputSize(photo, state);
  const matrix = pictureMatrix(photo, state, picture);
  const shown = sectionPixels(picture, section);
  const corners = [shown.x, shown.x + shown.width].flatMap((x) => [shown.y, shown.y + shown.height].map((y) => toPhoto(matrix, { x, y })));
  const more = 4 + Math.max(shown.width, shown.height) / 50;
  const side = (key: "x" | "y", length: number) => {
    const places = corners.map((corner) => corner[key]);
    const from = Math.max(0, Math.min(length - 1, Math.floor(Math.min(...places) - more)));
    return { from, length: Math.max(1, Math.min(length, Math.ceil(Math.max(...places) + more)) - from) };
  };
  const across = side("x", photo.width);
  const down = side("y", photo.height);
  return { x: across.from, y: down.from, width: across.length, height: down.length };
};

/** Turns the picture as the person sees it by 90 degrees clockwise. The crop keeps its content and its shape. */
export const rotateRight = (state: EditState): EditState => ({
  ...state,
  rotation: ({ 0: 90, 90: 180, 180: 270, 270: 0 } as const)[state.rotation],
  crop: {
    x: Math.max(0, 1 - state.crop.y - state.crop.height),
    y: state.crop.x,
    width: state.crop.height,
    height: state.crop.width,
  },
  aspect: typeof state.aspect === "string" ? state.aspect : { width: state.aspect.height, height: state.aspect.width },
  flipX: state.flipY,
  flipY: state.flipX,
});

/** Mirrors the picture as the person sees it. The crop keeps its content. */
export const flip = (state: EditState, axis: "x" | "y"): EditState => {
  const { crop, flipX, flipY } = state;
  return {
    ...state,
    straighten: 0 - state.straighten,
    ...(axis === "x"
      ? { flipX: !flipX, crop: { ...crop, x: Math.max(0, 1 - crop.x - crop.width) } }
      : { flipY: !flipY, crop: { ...crop, y: Math.max(0, 1 - crop.y - crop.height) } }),
  };
};
