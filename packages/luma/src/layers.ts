import type { Size } from "./geometry";
import { arrowHead } from "./render";
import type { EditState, Mark, Point, Redaction } from "./state";

/** Marks and redactions as one list. Redactions always come first, because they are drawn last. */
export type Layer = Mark | Redaction;
export type Rect = Point & Size;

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

let ruler: CanvasRenderingContext2D | null | undefined;
const textWidth = (text: string, size: number): number => {
  if (ruler === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 0;
    ruler = canvas.getContext("2d");
  }
  if (!ruler) return 0;
  ruler.font = `${size}px sans-serif`;
  return ruler.measureText(text).width;
};

/** The rectangle around a layer in pixels of the photo, with the width of its line. */
export const layerBounds = (layer: Layer, photo: Size): Rect => {
  const points = inPhoto(layer, photo);
  const width = lineWidth(layer, photo);
  if (layer.tool === "text") return { x: 0, y: 0, ...points[0], width: textWidth(layer.text, width), height: width * 1.2 };
  const pad = layer.tool === "arrow" ? width * arrowHead : width / 2;
  const x = Math.min(...points.map((point) => point.x)) - pad;
  const y = Math.min(...points.map((point) => point.y)) - pad;
  return {
    x,
    y,
    width: Math.max(...points.map((point) => point.x)) + pad - x,
    height: Math.max(...points.map((point) => point.y)) + pad - y,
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
const isHit = (layer: Layer, point: Point, reach: number, photo: Size): boolean => {
  const within = ({ x, y, width, height }: Rect, pad: number) =>
    point.x >= x - pad && point.x <= x + width + pad && point.y >= y - pad && point.y <= y + height + pad;
  if (layer.tool === "text" || layer.tool === "redact") return within(layerBounds(layer, photo), reach);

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
  if (layer.tool === "rect") return within(box, near) && !within(box, -near);
  const radiusX = box.width / 2;
  const radiusY = box.height / 2;
  if (radiusX <= near || radiusY <= near) return within(box, near);
  const share = Math.hypot((point.x - box.x - radiusX) / radiusX, (point.y - box.y - radiusY) / radiusY);
  return Math.abs(share - 1) * Math.min(radiusX, radiusY) <= near;
};

/** The topmost visible layer at a point. The point and the reach around it are in pixels of the photo. */
export const layerAt = (state: EditState, point: Point, reach: number, photo: Size): Layer | undefined =>
  layersOf(state).find((layer) => !(layer.tool !== "redact" && layer.hidden) && isHit(layer, point, reach, photo));

const mapPoints = <T extends Layer>(layer: T, change: (point: Point) => Point): T => {
  if (layer.tool !== "redact") return { ...layer, points: layer.points.map(change) };
  const [from, to] = layer.points;
  return { ...layer, points: [change(from), change(to)] };
};
/** Moves a layer by shares of the photo. */
export const moveLayer = <T extends Layer>(layer: T, dx: number, dy: number): T =>
  mapPoints(layer, ({ x, y }) => ({ x: x + dx, y: y + dy }));

/** Scales a layer around a fixed point, which is in shares of the photo as all points of a layer are. Text keeps its proportions. */
export const scaleLayer = <T extends Layer>(layer: T, fixed: Point, scaleX: number, scaleY: number): T => {
  const scaled = mapPoints(layer, ({ x, y }) => ({ x: fixed.x + (x - fixed.x) * scaleX, y: fixed.y + (y - fixed.y) * scaleY }));
  return scaled.tool === "text" ? { ...scaled, width: Math.max(1, scaled.width * Math.abs(scaleY)) } : scaled;
};
