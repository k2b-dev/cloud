import { describe, expect, test } from "bun:test";
import {
  type FrameCorner,
  layerAt,
  layerFrame,
  layerNumber,
  layersOf,
  moveLayer,
  nextLayerId,
  placeLayer,
  putLayer,
  raiseLayer,
  removeLayer,
  resizeLayer,
} from "./layers";
import { type DrawnMark, type EditState, initialState, type Redaction } from "./state";

const photo = { width: 1000, height: 500 };
const mark = (id: number, tool: DrawnMark["tool"], ...points: [number, number][]): DrawnMark => ({
  id,
  tool,
  color: "red",
  width: 4,
  points: points.map(([x, y]) => ({ x, y })),
});
const redaction = (id: number, [x, y]: [number, number], [toX, toY]: [number, number]): Redaction => ({
  id,
  tool: "redact",
  points: [
    { x, y },
    { x: toX, y: toY },
  ],
});
const state: EditState = {
  ...initialState(),
  marks: [mark(1, "rect", [0.1, 0.1], [0.5, 0.5]), mark(2, "pen", [0, 0.3], [1, 0.3]), mark(5, "rect", [0.2, 0.2], [0.4, 0.4])],
  redactions: [redaction(3, [0.6, 0.6], [0.7, 0.7]), redaction(4, [0.65, 0.65], [0.9, 0.9])],
};
const ids = (from: EditState) => layersOf(from).map(({ id }) => id);

describe("layers", () => {
  test("redactions come first and stay there however layers are sorted", () => {
    expect(ids(state)).toEqual([4, 3, 5, 2, 1]);
    expect(ids(raiseLayer(state, 1, 1))).toEqual([4, 3, 5, 1, 2]);
    expect(ids(raiseLayer(state, 5, 1))).toEqual([4, 3, 5, 2, 1]);
    expect(ids(raiseLayer(state, 3, -1))).toEqual([4, 3, 5, 2, 1]);
    expect(ids(raiseLayer(state, 3, 1))).toEqual([3, 4, 5, 2, 1]);
    expect(ids(placeLayer(state, 1, 0))).toEqual([4, 3, 1, 5, 2]);
    expect(ids(placeLayer(state, 5, 99))).toEqual([4, 3, 2, 1, 5]);
    expect(ids(placeLayer(state, 4, 99))).toEqual([3, 4, 5, 2, 1]);
    expect(placeLayer(state, 77, 0)).toBe(state);
  });

  test("a layer is added on top of its group, replaced in its place and removed", () => {
    const next = nextLayerId(state);
    expect(next).toBe(6);
    expect(ids(putLayer(state, mark(next, "pen", [0, 0])))).toEqual([4, 3, 6, 5, 2, 1]);
    expect(ids(putLayer(state, redaction(next, [0, 0], [1, 1])))).toEqual([6, 4, 3, 5, 2, 1]);
    const moved = putLayer(state, moveLayer(state.marks[0]!, 0.1, 0));
    expect(ids(moved)).toEqual(ids(state));
    expect(moved.marks[0]!.points[0]!.x).toBeCloseTo(0.2, 9);
    expect(ids(removeLayer(removeLayer(state, 3), 2))).toEqual([4, 5, 1]);
  });

  test("the number of a layer follows the order in which it was made, not its place", () => {
    const sorted = raiseLayer(raiseLayer(state, 1, 1), 1, 1);
    expect(sorted.marks.map((layer) => layerNumber(sorted, layer))).toEqual([1, 2, 1]);
  });

  test("the pointer finds the topmost visible layer near its line", () => {
    const at = (x: number, y: number, from = state) => layerAt(from, { x: x * 1000, y: y * 500 }, 5, photo)?.id;
    expect(at(0.67, 0.67)).toBe(4);
    expect(at(0.62, 0.62)).toBe(3);
    expect(at(0.2, 0.3)).toBe(5);
    expect(at(0.8, 0.3)).toBe(2);
    expect(at(0.1, 0.45)).toBe(1);
    // The inside of an outline belongs to what lies below it.
    expect(at(0.3, 0.35)).toBeUndefined();
    expect(at(0.8, 0.3, { ...state, marks: state.marks.map((layer) => ({ ...layer, hidden: true })) })).toBeUndefined();
    const round = { ...initialState(), marks: [mark(1, "ellipse", [0.2, 0.2], [0.6, 0.8]), mark(2, "arrow", [0.7, 0.1], [0.9, 0.9])] };
    expect(at(0.2, 0.5, round)).toBe(1);
    expect(at(0.4, 0.5, round)).toBeUndefined();
    expect(at(0.8, 0.5, round)).toBe(2);
    // A flat ellipse is hit near its line at every place, and not far beside its ends.
    const flat = { ...initialState(), marks: [mark(1, "ellipse", [0.1, 0.4], [0.9, 0.6])] };
    for (const [x, y, id] of [
      [0.095, 0.5, 1],
      [0.06, 0.5, undefined],
      [0.5, 0.39, 1],
      [0.5, 0.37, undefined],
      [0.5, 0.5, undefined],
    ] as const)
      expect([x, y, at(x, y, flat)]).toEqual([x, y, id]);
  });

  test("the frame follows what the person sees after a turn, a mirror and straightening", () => {
    const wide = mark(1, "rect", [0.1, 0.2], [0.5, 0.4]);
    // Pixels of the photo: 400 × 100 around the middle at 300, 150, and 4 thousandths of the long edge for the line.
    expect(layerFrame(state, wide, photo)).toEqual({ middle: { x: 300, y: 150 }, width: 404, height: 104, angle: 0 });
    const turned = layerFrame({ ...state, rotation: 90 }, wide, photo);
    expect([turned.width, turned.height].map(Math.round)).toEqual([104, 404]);
    expect(turned.middle.x).toBeCloseTo(300, 6);
    expect(layerFrame({ ...state, straighten: 10 }, wide, photo).angle).toBe(10);
  });

  test("a corner changes the size as the person sees it, and the opposite corner stays", () => {
    const wide = mark(1, "rect", [0.1, 0.2], [0.5, 0.4]);
    const at = (from: EditState, corner: FrameCorner, by: { x: number; y: number }, keepShape?: boolean) =>
      resizeLayer(from, wide, photo, corner, by, keepShape).points.map(({ x, y }) => [Math.round(x * 1000), Math.round(y * 500)]);
    expect(at(state, { x: 1, y: 1 }, { x: 100, y: 50 })).toEqual([
      [100, 100],
      [600, 250],
    ]);
    expect(at(state, { x: -1, y: -1 }, { x: 100, y: 50 })).toEqual([
      [200, 150],
      [500, 200],
    ]);
    expect(at(state, { x: 1, y: 1 }, { x: 400, y: 100 }, true)).toEqual([
      [100, 100],
      [900, 300],
    ]);
    // In a mirrored photo, the right corner that the person holds is the left one of the photo.
    expect(at({ ...state, flipX: true }, { x: 1, y: 1 }, { x: 50, y: 0 })).toEqual([
      [50, 100],
      [500, 200],
    ]);
    // Never past the opposite corner.
    expect(at(state, { x: 1, y: 1 }, { x: -900, y: -900 })).toEqual([
      [100, 100],
      [105, 105],
    ]);
    // A straight line has no height that could grow, so its end follows the corner.
    const line = mark(1, "arrow", [0.1, 0.2], [0.5, 0.2]);
    const [, end] = resizeLayer(state, line, photo, { x: 1, y: 1 }, { x: 0, y: 50 }).points;
    expect([end!.x, end!.y]).toEqual([0.5, 0.3]);
  });

  test("a redaction can be resized as well", () => {
    const [from, to] = resizeLayer(state, redaction(1, [0.2, 0.2], [0.4, 0.4]), photo, { x: 1, y: 1 }, { x: 200, y: 200 }).points;
    expect(from.x).toBeCloseTo(0.2, 9);
    expect([to.x, to.y]).toEqual([expect.closeTo(0.6, 9), expect.closeTo(0.8, 9)]);
  });
});
