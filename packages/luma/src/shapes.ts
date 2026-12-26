import type { Size } from "./geometry";
import type { Point, Shape, ShapeMark } from "./state";

/** A step along an outline, in shares of the box around it: a straight line, or a curve with two points that pull at it. */
type Step = { to: Point; by?: readonly [Point, Point] };
const line = (x: number, y: number): Step => ({ to: { x, y } });
const curve = (x1: number, y1: number, x2: number, y2: number, x: number, y: number): Step => ({
  to: { x, y },
  by: [
    { x: x1, y: y1 },
    { x: x2, y: y2 },
  ],
});

/** Four curves with this pull are a circle. */
const pull = 0.27614;
const [near, far] = [0.5 - pull, 0.5 + pull];
/** Five tips on a circle and five corners between them. The box is as large as the tips reach. */
const star = Array.from({ length: 10 }, (_, index) => {
  const angle = (index * Math.PI) / 5;
  const reach = index % 2 ? 0.4 : 1;
  const [width, height] = [2 * Math.sin((2 * Math.PI) / 5), 1 + Math.cos(Math.PI / 5)];
  return line(0.5 + (reach * Math.sin(angle)) / width, (1 - reach * Math.cos(angle)) / height);
});
/** Each outline is closed, so it starts where its last step ends. Every shape is the same when it is mirrored left to right. */
const outlines: Record<Shape, readonly Step[]> = {
  rectangle: [line(0, 0), line(1, 0), line(1, 1), line(0, 1)],
  ellipse: [curve(far, 0, 1, near, 1, 0.5), curve(1, far, far, 1, 0.5, 1), curve(near, 1, 0, far, 0, 0.5), curve(0, near, near, 0, 0.5, 0)],
  triangle: [line(0.5, 0), line(1, 1), line(0, 1)],
  star,
  heart: [
    curve(0.55, 0.08, 0.64, 0, 0.74, 0),
    curve(0.89, 0, 1, 0.12, 1, 0.29),
    curve(1, 0.55, 0.74, 0.77, 0.5, 1),
    curve(0.26, 0.77, 0, 0.55, 0, 0.29),
    curve(0, 0.12, 0.11, 0, 0.26, 0),
    curve(0.36, 0, 0.45, 0.08, 0.5, 0.21),
  ],
};
const start = { x: 0, y: 0 };

/** The outline of a shape in pixels of the photo, with its top where the mark says. */
const stepsOf = ({ shape, top, points }: ShapeMark, photo: Size): Step[] => {
  const [first = start, last = first] = [points[0], points.at(-1)];
  const cos = { 0: 1, 90: 0, 180: -1, 270: 0 }[top];
  const sin = { 0: 0, 90: 1, 180: 0, 270: -1 }[top];
  const place = ({ x, y }: Point): Point => ({
    x: ((first.x + last.x) / 2 + ((x - 0.5) * cos - (y - 0.5) * sin) * Math.abs(last.x - first.x)) * photo.width,
    y: ((first.y + last.y) / 2 + ((x - 0.5) * sin + (y - 0.5) * cos) * Math.abs(last.y - first.y)) * photo.height,
  });
  return outlines[shape].map(({ to, by }) => ({ to: place(to), by: by && [place(by[0]), place(by[1])] }));
};

/** Adds the closed outline to the path of a canvas, so that the last corner looks like all others. */
export const traceShape = (context: CanvasRenderingContext2D, mark: ShapeMark, photo: Size): void => {
  const steps = stepsOf(mark, photo);
  const { x, y } = steps.at(-1)?.to ?? start;
  context.moveTo(x, y);
  for (const { to, by } of steps) {
    if (by) context.bezierCurveTo(by[0].x, by[0].y, by[1].x, by[1].y, to.x, to.y);
    else context.lineTo(to.x, to.y);
  }
  context.closePath();
};

/** So many straight pieces stand for a curve when a person presses near it. */
const pieces = 12;
/** The corners of the outline in pixels of the photo, with curves as short straight pieces. */
export const outlineOf = (mark: ShapeMark, photo: Size): Point[] => {
  const steps = stepsOf(mark, photo);
  return steps.flatMap(({ to, by }, index) => {
    if (!by) return [to];
    const from = steps.at(index - 1)?.to ?? to;
    return Array.from({ length: pieces }, (_, piece) => {
      const way = (piece + 1) / pieces;
      const rest = 1 - way;
      const at = (axis: "x" | "y") =>
        rest ** 3 * from[axis] + 3 * rest ** 2 * way * by[0][axis] + 3 * rest * way ** 2 * by[1][axis] + way ** 3 * to[axis];
      return { x: at("x"), y: at("y") };
    });
  });
};

/** Whether a point lies in the area that an outline goes around: a line from there to the side crosses it an odd number of times. */
export const isInside = (outline: readonly Point[], { x, y }: Point): boolean =>
  outline.filter((to, index) => {
    const from = outline.at(index - 1) ?? to;
    return from.y > y !== to.y > y && x < from.x + ((y - from.y) / (to.y - from.y)) * (to.x - from.x);
  }).length %
    2 ===
  1;
