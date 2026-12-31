import { setFont } from "./fonts";
import { outputSize, pictureMatrix, type Size, toPhoto, toPicture, turnedSize } from "./geometry";
import { isInside, outlineOf } from "./shapes";
import type { EditState, Mark, Point, Redaction, Rotation, TextFont, TextMark } from "./state";

/** Marks and redactions as one list. Redactions always come first, because they are drawn last. */
export type Layer = Mark | Redaction;
/**
 * The box around a layer as the person sees it: its middle in pixels of the photo, its lengths in the same pixels, and how
 * far it is turned in the picture, in degrees clockwise.
 */
export type LayerFrame = Size & { middle: Point; angle: number };

/** All layers from the top down. */
export const layersOf = ({ marks, redactions }: EditState): Layer[] => [...redactions.toReversed(), ...marks.toReversed()];

/** An id for the next layer of this state. */
export const nextLayerId = (state: EditState): number => 1 + Math.max(0, ...layersOf(state).map(({ id }) => id));

/** What a person takes a layer for: the tool, or the shape that it drew. */
export const layerKind = (layer: Layer) => (layer.tool === "shape" ? layer.shape : layer.tool);
/** Position among the layers of the same kind, from 1, in the order in which they were made. Sorting does not change it. */
export const layerNumber = (state: EditState, layer: Layer): number =>
  1 + layersOf(state).filter((other) => layerKind(other) === layerKind(layer) && other.id < layer.id).length;

/** Applies a change to the marks or to the redactions, whichever has the layer. */
const changeGroup = (
  state: EditState,
  id: number,
  change: <T extends Layer>(group: readonly T[], index: number) => readonly T[],
): EditState => {
  const mark = state.marks.findIndex((layer) => layer.id === id);
  if (mark >= 0) return { ...state, marks: change(state.marks, mark) };
  const redaction = state.redactions.findIndex((layer) => layer.id === id);
  return redaction >= 0 ? { ...state, redactions: change(state.redactions, redaction) } : state;
};

/** Adds a layer on top of its group, or puts it in the place of the layer with the same id. */
export const putLayer = (state: EditState, layer: Layer): EditState => {
  const put = <T extends Layer>(group: readonly T[], next: T) =>
    group.some(({ id }) => id === next.id) ? group.map((old) => (old.id === next.id ? next : old)) : [...group, next];
  return layer.tool === "redact" ? { ...state, redactions: put(state.redactions, layer) } : { ...state, marks: put(state.marks, layer) };
};
export const removeLayer = (state: EditState, id: number): EditState => changeGroup(state, id, (group, index) => group.toSpliced(index, 1));

/** Moves a layer to a place in its group, counted from the top, where 0 is the topmost. A redaction never leaves the top. */
export const placeLayer = (state: EditState, id: number, fromTop: number): EditState =>
  changeGroup(state, id, (group, index) => {
    const target = Math.max(0, Math.min(group.length - 1, group.length - 1 - fromTop));
    const rest = group.toSpliced(index, 1);
    return target === index ? group : [...rest.slice(0, target), ...group.slice(index, index + 1), ...rest.slice(target)];
  });
export const raiseLayer = (state: EditState, id: number, by: 1 | -1): EditState => {
  const group = [state.marks, state.redactions].find((layers) => layers.some((layer) => layer.id === id)) ?? [];
  return placeLayer(state, id, group.length - 1 - group.findIndex((layer) => layer.id === id) - by);
};

const inPhoto = ({ points }: Layer, photo: Size): Point[] => points.map(({ x, y }) => ({ x: x * photo.width, y: y * photo.height }));
/** Width of a line, or height of text, in pixels of the photo. */
const lineWidth = (layer: Layer, photo: Size) =>
  layer.tool === "redact" || (layer.tool === "shape" && layer.color === null)
    ? 0
    : (layer.width * Math.max(photo.width, photo.height)) / 1000;

let ruler: CanvasRenderingContext2D | null | undefined;
const measure = (text: string, size: number, font: TextFont): TextMetrics | undefined => {
  if (ruler === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    ruler = canvas.getContext("2d");
  }
  if (!ruler) return undefined;
  setFont(ruler, size, font);
  return ruler.measureText(text);
};
const textWidth = (text: string, size: number, font: TextFont): number => measure(text, size, font)?.width ?? 0;
/**
 * Height of a line of text and how far the letters stand below its top, in sizes of the letters. Both are the font's own, so
 * that no letter reaches out of its line.
 */
export const textLine = (font: TextFont): { height: number; baseline: number } => {
  // Of large letters, because a browser rounds these lengths to whole pixels.
  const { fontBoundingBoxAscent = 1000, fontBoundingBoxDescent = 250 } = measure("x", 1000, font) ?? {};
  return { height: (fontBoundingBoxAscent + fontBoundingBoxDescent) / 1000, baseline: fontBoundingBoxAscent / 1000 };
};

const whole = { x: 0, y: 0, width: 1, height: 1 };
const along = (point: Point, direction: Point) => point.x * direction.x + point.y * direction.y;

/** The ways to the right and down for the person who looks at the picture, in the photo. */
const waysOf = (state: EditState, photo: Size, straighten: number) => {
  const turned = { ...state, crop: whole, straighten };
  const { a, b, c, d } = pictureMatrix(photo, turned, turnedSize(photo, turned));
  const scale = Math.hypot(a, b);
  return { right: { x: a / scale, y: c / scale }, down: { x: b / scale, y: d / scale } };
};
/** Where a shape has its top in the photo, so that it is upright for the person who draws it now. */
export const shapeTop = (state: EditState, photo: Size): Rotation => {
  const { down } = waysOf(state, photo, 0);
  if (Math.abs(down.y) > 0.5) return down.y > 0 ? 0 : 180;
  return down.x < 0 ? 90 : 270;
};

/**
 * The points of a layer in a box whose sides point to the right and down for the person who looks at the picture. Text is
 * always level. Everything else turns with the photo when a person straightens it.
 */
const boxOf = (state: EditState, layer: Layer, photo: Size) => {
  const { right, down } = waysOf(state, photo, layer.tool === "text" ? state.straighten : 0);
  const points = inPhoto(layer, photo).map((point) => ({ x: along(point, right), y: along(point, down) }));
  const left = Math.min(...points.map(({ x }) => x));
  const top = Math.min(...points.map(({ y }) => y));
  const line = lineWidth(layer, photo);
  const size =
    layer.tool === "text"
      ? { width: textWidth(layer.text, line, layer.font), height: line * textLine(layer.font).height }
      : { width: Math.max(...points.map(({ x }) => x)) - left, height: Math.max(...points.map(({ y }) => y)) - top };
  /** Back to pixels of the photo. */
  const toPhoto = (x: number, y: number): Point => ({ x: x * right.x + y * down.x, y: x * right.y + y * down.y });
  return { right, down, points, left, top, ...size, toPhoto };
};

/** The box around a layer, with the width of its line. */
export const layerFrame = (state: EditState, layer: Layer, photo: Size): LayerFrame => {
  const { left, top, width, height, toPhoto } = boxOf(state, layer, photo);
  const line = layer.tool === "text" ? 0 : lineWidth(layer, photo);
  return {
    middle: toPhoto(left + width / 2, top + height / 2),
    width: width + line,
    height: height + line,
    angle: layer.tool === "text" ? 0 : state.straighten,
  };
};

const distanceToLine = (point: Point, from: Point, to: Point) => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = dx * dx + dy * dy;
  const way = length ? Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / length)) : 0;
  return Math.hypot(point.x - from.x - way * dx, point.y - from.y - way * dy);
};

/** Lines are hit near the line. Text, redactions and shapes with a fill are hit anywhere inside as well. */
const isHit = (state: EditState, layer: Layer, point: Point, reach: number, photo: Size): boolean => {
  const within = ({ x, y }: Point, box: Point & Size, pad: number) =>
    x >= box.x - pad && x <= box.x + box.width + pad && y >= box.y - pad && y <= box.y + box.height + pad;
  if (layer.tool === "text" || layer.tool === "redact") {
    const { right, down, left, top, width, height } = boxOf(state, layer, photo);
    return within({ x: along(point, right), y: along(point, down) }, { x: left, y: top, width, height }, reach);
  }

  const points = inPhoto(layer, photo);
  const near = reach + lineWidth(layer, photo) / 2;
  const [first] = points;
  const last = points.at(-1);
  if (!first || !last) return false;
  if (layer.tool === "shape") {
    const outline = outlineOf(layer, photo);
    if (layer.fill !== null && isInside(outline, point)) return true;
    return outline.some((to, index) => distanceToLine(point, outline.at(index - 1) ?? to, to) <= near);
  }
  if (layer.tool === "arrow") return distanceToLine(point, first, last) <= near;
  return points.some((to, index) => distanceToLine(point, points[index - 1] ?? to, to) <= near);
};

/** The topmost visible layer at a point. The point and the reach around it are in pixels of the photo. */
export const layerAt = (state: EditState, point: Point, reach: number, photo: Size): Layer | undefined =>
  layersOf(state).find((layer) => !(layer.tool !== "redact" && layer.hidden) && isHit(state, layer, point, reach, photo));

const mapPoints = <T extends Layer>(layer: T, change: (point: Point, index: number) => Point): T => {
  if (layer.tool !== "redact") return { ...layer, points: layer.points.map(change) };
  const [from, to] = layer.points;
  return { ...layer, points: [change(from, 0), change(to, 1)] };
};
/** Moves a layer by shares of the photo. */
export const moveLayer = <T extends Layer>(layer: T, dx: number, dy: number): T =>
  mapPoints(layer, ({ x, y }) => ({ x: x + dx, y: y + dy }));

/**
 * Puts a text into the picture as a whole, with the shortest move. A text that is longer than the picture covers all of its
 * width instead. `least` is a width that the text has at least, in pixels of the photo.
 */
export const fitText = (state: EditState, mark: TextMark, photo: Size, least = 0): TextMark => {
  const [corner] = inPhoto(mark, photo);
  if (!corner) return mark;
  const picture = outputSize(photo, state);
  const matrix = pictureMatrix(photo, state, picture);
  const scale = Math.hypot(matrix.a, matrix.b);
  const frame = layerFrame(state, mark, photo);
  const inside = (at: number, length: number, room: number) =>
    Math.max(Math.min(0, room - length), Math.min(at, Math.max(0, room - length)));
  const at = toPicture(matrix, corner);
  const x = inside(at.x, Math.max(frame.width, least) * scale, picture.width);
  const y = inside(at.y, frame.height * scale, picture.height);
  if (Math.hypot(x - at.x, y - at.y) < 0.001) return mark;
  const next = toPhoto(matrix, { x, y });
  return { ...mark, points: [{ x: next.x / photo.width, y: next.y / photo.height }] };
};

/** The width or height of a text, and the length of the picture along it. */
type Axis = { length: number; room: number };
/** The largest share of its length that the picture can show. */
const mostOf = ({ length, room }: Axis) => Math.min(1, room / length);
/**
 * The share of its length that is seen, for a text of which `share` is to be seen, `times` as much to make up for its other
 * length. The picture shows at most `mostOf` the axis. What is more than that draws together within the last half pixel, so
 * that no two shares look alike and the way back is known.
 */
const bend = (share: number, axis: Axis, times: number): number => {
  const most = mostOf(axis);
  const from = most - 0.5 / axis.length;
  return share * times <= from ? share * times : from + ((share - from / times) * (most - from)) / (1 - from / times);
};
const unbend = (seen: number, axis: Axis, times: number): number => {
  const most = mostOf(axis);
  const from = most - 0.5 / axis.length;
  return seen <= from ? seen / times : from / times + ((seen - from) * (1 - from / times)) / (most - from);
};
/**
 * How many times as much of a length is to be seen, because the picture is too short for `share` of the other one. So the
 * same area of the text stays in the picture, as far as there is room.
 */
const madeUp = (axis: Axis, share: number, other: Axis): number => {
  const seen = bend(share, other, 1);
  return mostOf(axis) === 1 && seen < share ? share / seen : 1;
};

/**
 * Where a text stands on one axis: `side` from -1 to 1 in the free room, from the start to the end, and `seen`, the share of
 * its length that is in the picture. Over an edge, it is the edge on that side.
 */
type Spot = { side: number; seen: number };
/** `offset` is from the middle of the picture to the middle of the text. */
const spotOf = (offset: number, { length, room }: Axis): Spot => {
  const free = Math.abs(room - length) / 2;
  return {
    side: free ? Math.max(-1, Math.min(1, offset / free)) : Math.sign(offset),
    seen: (Math.min(length, room) - Math.max(0, Math.abs(offset) - free)) / length,
  };
};
const offsetOf = ({ side, seen }: Spot, { length, room }: Axis): number =>
  (side * Math.abs(room - length)) / 2 + Math.sign(side) * (Math.min(length, room) - seen * length);

/**
 * A text after the photo was turned or mirrored. A text that is wholly in the picture and no longer than its sides keeps its
 * corner in the photo and is moved in from there. Any other text is turned as the box that the person saw: it hangs over the
 * edge that now lies where the old edge was, with as much of its area in the picture as before, and the same turns back lead
 * to the same place. What the edit cuts off or brings back besides the turn moves nothing.
 */
const turnText = (before: EditState, after: EditState, mark: TextMark, photo: Size): TextMark => {
  const { left, top, width, height, right, down } = boxOf(before, mark, photo);
  const turned = turnedSize(photo, before);
  const size = { width: turned.width * before.crop.width, height: turned.height * before.crop.height };
  const matrix = pictureMatrix(photo, before, size);
  // A straightened photo is enlarged. From here on, all lengths are in pixels of the photo.
  const zoom = Math.hypot(matrix.a, matrix.b);
  const picture = { width: size.width / zoom, height: size.height / zoom };
  const middle = toPhoto(matrix, { x: size.width / 2, y: size.height / 2 });
  const offset = { x: left + width / 2 - along(middle, right), y: top + height / 2 - along(middle, down) };

  // A text that is longer than a side of the picture goes this way also where it has room, so that it finds its way back.
  const short = Math.min(picture.width, picture.height);
  // Only the noise of the numbers counts as inside: a turn may make what hangs over a small part of a pixel.
  const isInside = (length: number, offset: number, room: number) => length <= short && length / 2 + Math.abs(offset) - room / 2 < 1e-6;
  if (isInside(width, offset.x, picture.width) && isInside(height, offset.y, picture.height)) return fitText(after, mark, photo);

  const old = waysOf(before, photo, 0);
  const now = waysOf(after, photo, 0);
  const isSideways = Math.abs(along(old.right, now.right)) < 0.5;
  const room = isSideways ? { width: picture.height, height: picture.width } : picture;
  // An empty text has no width, and nothing of it could be seen.
  const long = width || 1;
  const wide: Axis = { length: long, room: picture.width };
  const high: Axis = { length: height, room: picture.height };
  const across = spotOf(offset.x, wide);
  const upright = spotOf(offset.y, high);
  // The shares of the text itself, before a picture that is too short took from them.
  const share = {
    across: unbend(across.seen, wide, madeUp(wide, unbend(upright.seen, high, 1), high)),
    upright: unbend(upright.seen, high, madeUp(high, unbend(across.seen, wide, 1), wide)),
  };
  /** The side and share that now lie along `way`, the side counted in its direction. */
  const nowAlong = (way: Point) => {
    const isAcross = Math.abs(along(old.right, way)) > 0.5;
    const [{ side }, direction] = isAcross ? [across, old.right] : [upright, old.down];
    return { side: side * Math.sign(along(direction, way)), share: isAcross ? share.across : share.upright };
  };
  const [toX, toY] = [nowAlong(now.right), nowAlong(now.down)];
  const nextWide: Axis = { length: long, room: room.width };
  const nextHigh: Axis = { length: height, room: room.height };
  const seenX = bend(toX.share, nextWide, madeUp(nextWide, toY.share, nextHigh));
  const seenY = bend(toY.share, nextHigh, madeUp(nextHigh, toX.share, nextWide));
  const x = offsetOf({ side: toX.side, seen: seenX }, nextWide) - width / 2;
  const y = offsetOf({ side: toY.side, seen: seenY }, nextHigh) - height / 2;
  // A mirrored photo leans the other way when it is straightened.
  const isMirrored = (before.flipX !== after.flipX) !== (before.flipY !== after.flipY);
  const level = waysOf(after, photo, isMirrored ? -before.straighten : before.straighten);
  return {
    ...mark,
    points: [
      {
        x: (middle.x + x * level.right.x + y * level.down.x) / photo.width,
        y: (middle.y + x * level.right.y + y * level.down.y) / photo.height,
      },
    ],
  };
};

/**
 * What an edit does to the texts besides what it is for: a text that is new, has other words, another size or another font,
 * stays in the picture as a whole. When the photo is turned or mirrored, `turnText` says where a text goes. Moving a text and
 * cutting the picture leave it alone, and a turn does not bring back what a person has cut off.
 */
export const keepTexts = (before: EditState, after: EditState, photo: Size): EditState => {
  const isTurned = before.rotation !== after.rotation || before.flipX !== after.flipX || before.flipY !== after.flipY;
  const keep = (mark: Mark): Mark => {
    if (mark.tool !== "text") return mark;
    const old = before.marks.find(({ id }) => id === mark.id);
    const isSame = old?.tool === "text" && old.text === mark.text && old.width === mark.width && old.font === mark.font;
    if (!isSame) return fitText(after, mark, photo);
    return isTurned ? turnText(before, after, mark, photo) : mark;
  };
  const marks = after.marks.map(keep);
  return marks.some((mark, index) => mark !== after.marks[index]) ? { ...after, marks } : after;
};

/** The smallest length to make a layer, as a share of the photo's long edge. */
const leastLength = 1 / 200;
/** The end of a box that a person draws from a place, both in shares of the photo. A flat box still has an area to be seen. */
export const boxEnd = (from: Point, to: Point, photo: Size): Point => {
  const least = Math.max(photo.width, photo.height) * leastLength;
  const end = (from: number, to: number, length: number) =>
    Math.abs(to - from) * length < least ? from + ((to < from ? -1 : 1) * least) / length : to;
  return { x: end(from.x, to.x, photo.width), y: end(from.y, to.y, photo.height) };
};

/** Which corner of the frame a person holds: -1 is left or top, 1 is right or bottom. */
export type FrameCorner = { x: -1 | 1; y: -1 | 1 };

/**
 * Moves a corner of the frame by pixels of the photo, along the sides of the frame. The opposite corner stays. Text always
 * keeps its proportions, everything else only on request.
 */
export const resizeLayer = <T extends Layer>(
  state: EditState,
  layer: T,
  photo: Size,
  corner: FrameCorner,
  { x: dx, y: dy }: Point,
  keepShape = layer.tool === "text",
): T => {
  const { left, top, width, height, points, toPhoto } = boxOf(state, layer, photo);
  const least = Math.max(photo.width, photo.height) * leastLength;
  const grow = (length: number, by: number) => Math.max(Math.min(length, least), length + by);
  // The way of the corner along the diagonal, so that both lengths count.
  const wide = Math.hypot(width, height);
  const factor = wide ? grow(wide, (corner.x * dx * width + corner.y * dy * height) / wide) / wide : 1;
  const next = keepShape
    ? { width: width * factor, height: height * factor }
    : { width: grow(width, corner.x * dx), height: grow(height, corner.y * dy) };
  const start = { x: corner.x > 0 ? left : left + width - next.width, y: corner.y > 0 ? top : top + height - next.height };
  const moved = mapPoints(layer, (_, index) => {
    const { x, y } = points[index] ?? { x: left, y: top };
    // A straight line along one side has no length to grow from, so its end follows the corner.
    const isEnd = index === points.length - 1;
    const shareX = width ? (x - left) / width : Number(isEnd === corner.x > 0);
    const shareY = height ? (y - top) / height : Number(isEnd === corner.y > 0);
    const point = toPhoto(start.x + next.width * shareX, start.y + next.height * shareY);
    return { x: point.x / photo.width, y: point.y / photo.height };
  });
  return moved.tool === "text" ? { ...moved, width: moved.width * factor } : moved;
};
