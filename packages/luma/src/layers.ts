import { outputSize, pictureMatrix, type Size, toPhoto, toPicture, turnedSize } from "./geometry";
import type { EditState, Mark, Point, Redaction, TextMark } from "./state";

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

/** Position among the layers of the same kind, from 1, in the order in which they were made. Sorting does not change it. */
export const layerNumber = (state: EditState, layer: Layer): number =>
  1 + layersOf(state).filter((other) => other.tool === layer.tool && other.id < layer.id).length;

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
const lineWidth = (layer: Layer, photo: Size) => (layer.tool === "redact" ? 0 : (layer.width * Math.max(photo.width, photo.height)) / 1000);

/** Height of a line of text, in sizes of its letters. */
export const textLine = 1.2;
let ruler: CanvasRenderingContext2D | null | undefined;
const measure = (text: string, size: number): TextMetrics | undefined => {
  if (ruler === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    ruler = canvas.getContext("2d");
  }
  if (!ruler) return undefined;
  ruler.font = `${size}px sans-serif`;
  return ruler.measureText(text);
};
const textWidth = (text: string, size: number): number => measure(text, size)?.width ?? 0;
/** How far the letters stand on their line below its top, in sizes of the letters. They are in the middle of the line. */
export const textBaseline = (): number => {
  // Of large letters, because a browser rounds these lengths to whole pixels.
  const { fontBoundingBoxAscent = 900, fontBoundingBoxDescent = 200 } = measure("x", 1000) ?? {};
  return (textLine + (fontBoundingBoxAscent - fontBoundingBoxDescent) / 1000) / 2;
};

const whole = { x: 0, y: 0, width: 1, height: 1 };
const along = (point: Point, direction: Point) => point.x * direction.x + point.y * direction.y;

/**
 * The points of a layer in a box whose sides point to the right and down for the person who looks at the picture. Text is
 * always level. Everything else turns with the photo when a person straightens it.
 */
const boxOf = (state: EditState, layer: Layer, photo: Size) => {
  const turned = { ...state, crop: whole, straighten: layer.tool === "text" ? state.straighten : 0 };
  const { a, b, c, d } = pictureMatrix(photo, turned, turnedSize(photo, turned));
  const scale = Math.hypot(a, b);
  const right = { x: a / scale, y: c / scale };
  const down = { x: b / scale, y: d / scale };
  const points = inPhoto(layer, photo).map((point) => ({ x: along(point, right), y: along(point, down) }));
  const left = Math.min(...points.map(({ x }) => x));
  const top = Math.min(...points.map(({ y }) => y));
  const line = lineWidth(layer, photo);
  const size =
    layer.tool === "text"
      ? { width: textWidth(layer.text, line), height: line * textLine }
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

/** Lines and outlines are hit near the line, text and redactions anywhere inside. */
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
  if (layer.tool === "arrow") return distanceToLine(point, first, last) <= near;
  if (layer.tool === "pen" || layer.tool === "highlighter")
    return points.some((to, index) => distanceToLine(point, points[index - 1] ?? to, to) <= near);

  const box = {
    x: Math.min(first.x, last.x),
    y: Math.min(first.y, last.y),
    width: Math.abs(last.x - first.x),
    height: Math.abs(last.y - first.y),
  };
  if (layer.tool === "rect") return within(point, box, near) && !within(point, box, -near);
  const radiusX = box.width / 2;
  const radiusY = box.height / 2;
  if (radiusX <= near || radiusY <= near) return within(point, box, near);
  const x = (point.x - box.x) / radiusX - 1;
  const y = (point.y - box.y) / radiusY - 1;
  const share = Math.hypot(x, y);
  // How much the share grows with each pixel at this place, because a flat ellipse is long in one direction only.
  return Math.abs(share - 1) * share < near * Math.hypot(x / radiusX, y / radiusY);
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

/**
 * What an edit does to the texts besides what it is for: a text that is new, has other words or another size, or whose
 * photo was turned or mirrored, stays in the picture as a whole. Moving a text and cutting the picture leave it alone, and a
 * turn does not bring back what a person has cut off.
 */
export const keepTexts = (before: EditState, after: EditState, photo: Size): EditState => {
  const isTurned = before.rotation !== after.rotation || before.flipX !== after.flipX || before.flipY !== after.flipY;
  const keep = (mark: Mark): Mark => {
    if (mark.tool !== "text") return mark;
    const old = before.marks.find(({ id }) => id === mark.id);
    if (old?.tool !== "text" || old.text !== mark.text || old.width !== mark.width) return fitText(after, mark, photo);
    return isTurned && fitText(before, old, photo) === old ? fitText(after, mark, photo) : mark;
  };
  const marks = after.marks.map(keep);
  return marks.some((mark, index) => mark !== after.marks[index]) ? { ...after, marks } : after;
};

/** Which corner of the frame a person holds: -1 is left or top, 1 is right or bottom. */
export type FrameCorner = { x: -1 | 1; y: -1 | 1 };
/** The smallest length to make a layer, as a share of the photo's long edge. */
const leastLength = 1 / 200;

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
