import { afterAll, describe, expect, test } from "bun:test";
import { flip, pictureMatrix, rotateRight, toPicture, turnedSize } from "./geometry";
import {
  boxEnd,
  type FrameCorner,
  fitText,
  keepTexts,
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
  shapeTop,
} from "./layers";
import {
  type DrawnMark,
  type EditState,
  initialState,
  type Redaction,
  type Rotation,
  type Shape,
  type ShapeMark,
  type TextMark,
} from "./state";

const photo = { width: 1000, height: 500 };
const mark = (id: number, tool: DrawnMark["tool"], ...points: [number, number][]): DrawnMark => ({
  id,
  tool,
  color: "red",
  width: 4,
  points: points.map(([x, y]) => ({ x, y })),
});
const drawn = (id: number, shape: Shape, from: [number, number], to: [number, number], fill: string | null = null): ShapeMark => ({
  ...mark(id, "pen", from, to),
  tool: "shape",
  shape,
  top: 0,
  fill,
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
  marks: [drawn(1, "rectangle", [0.1, 0.1], [0.5, 0.5]), mark(2, "pen", [0, 0.3], [1, 0.3]), drawn(5, "rectangle", [0.2, 0.2], [0.4, 0.4])],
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
    const round = { ...initialState(), marks: [drawn(1, "ellipse", [0.2, 0.2], [0.6, 0.8]), mark(2, "arrow", [0.7, 0.1], [0.9, 0.9])] };
    expect(at(0.2, 0.5, round)).toBe(1);
    expect(at(0.4, 0.5, round)).toBeUndefined();
    expect(at(0.8, 0.5, round)).toBe(2);
    // A flat ellipse is hit near its line at every place, and not far beside its ends.
    const flat = { ...initialState(), marks: [drawn(1, "ellipse", [0.1, 0.4], [0.9, 0.6])] };
    for (const [x, y, id] of [
      [0.095, 0.5, 1],
      [0.06, 0.5, undefined],
      [0.5, 0.39, 1],
      [0.5, 0.37, undefined],
      [0.5, 0.5, undefined],
    ] as const)
      expect([x, y, at(x, y, flat)]).toEqual([x, y, id]);
  });

  test("a shape is hit at its line, and with a fill anywhere inside, in every direction of its drag", () => {
    const places: [shape: Shape, inside: [number, number], outside: [number, number], line: [number, number]][] = [
      ["rectangle", [0.45, 0.5], [0.62, 0.5], [0.2, 0.5]],
      ["ellipse", [0.4, 0.5], [0.22, 0.24], [0.2, 0.5]],
      // Above its middle, a triangle is narrow. A star has corners between its tips, and a heart one at the top.
      ["triangle", [0.4, 0.5], [0.22, 0.25], [0.4, 0.8]],
      ["star", [0.4, 0.5], [0.4, 0.78], [0.4, 0.2]],
      ["heart", [0.4, 0.5], [0.4, 0.23], [0.4, 0.8]],
    ];
    const hits = (mark: ShapeMark, [x, y]: [number, number]) =>
      layerAt({ ...initialState(), marks: [mark] }, { x: x * 1000, y: y * 500 }, 5, photo) !== undefined;
    for (const [shape, inside, outside, line] of places) {
      for (const [x, toX] of [
        [0.2, 0.6],
        [0.6, 0.2],
      ])
        for (const [y, toY] of [
          [0.2, 0.8],
          [0.8, 0.2],
        ]) {
          const base = drawn(1, shape, [x!, y!], [toX!, toY!]);
          const found = [inside, outside, line].flatMap((place) => [
            hits(base, place),
            hits({ ...base, fill: "blue" }, place),
            hits({ ...base, fill: "blue", color: null }, place),
          ]);
          expect([shape, x, y, ...found]).toEqual([shape, x, y, false, true, true, false, false, false, true, true, true]);
        }
    }
  });

  test("a shape is upright for the person who draws it, and turns with the photo afterwards", () => {
    const tips: [Partial<EditState>, Rotation][] = [
      [{}, 0],
      [{ flipX: true }, 0],
      [{ flipY: true }, 180],
      [{ rotation: 90 }, 270],
      [{ rotation: 90, flipX: true }, 270],
      [{ rotation: 90, flipY: true }, 90],
      [{ rotation: 180 }, 180],
      [{ rotation: 270, straighten: 12 }, 90],
    ];
    for (const [change, top] of tips) expect({ change, top: shapeTop({ ...state, ...change }, photo) }).toEqual({ change, top });
    // The tip of a triangle points to the right side of the photo.
    const turned = { ...state, marks: [{ ...drawn(1, "triangle", [0.2, 0.2], [0.6, 0.8]), top: 90 as const }] };
    const at = (x: number, y: number) => layerAt({ ...turned, redactions: [] }, { x: x * 1000, y: y * 500 }, 5, photo)?.id;
    expect([at(0.6, 0.5), at(0.2, 0.5), at(0.6, 0.3), at(0.2, 0.22)]).toEqual([1, 1, undefined, 1]);
  });

  test("a box is never so flat that nobody could see its area", () => {
    const end = boxEnd({ x: 0.5, y: 0.5 }, { x: 0.8, y: 0.5 }, photo);
    expect([end.x, end.y]).toEqual([0.8, expect.closeTo(0.51, 9)]);
    expect(boxEnd({ x: 0.5, y: 0.5 }, { x: 0.4999, y: 0.1 }, photo)).toEqual({ x: expect.closeTo(0.495, 9), y: 0.1 });
    // Without a line, the frame has no width for it.
    expect(layerFrame(state, drawn(1, "star", [0.1, 0.2], [0.5, 0.4]), photo).width).toBe(404);
    expect(layerFrame(state, { ...drawn(1, "star", [0.1, 0.2], [0.5, 0.4], "red"), color: null }, photo).width).toBe(400);
  });

  test("the frame follows what the person sees after a turn, a mirror and straightening", () => {
    const wide = drawn(1, "rectangle", [0.1, 0.2], [0.5, 0.4]);
    // Pixels of the photo: 400 × 100 around the middle at 300, 150, and 4 thousandths of the long edge for the line.
    expect(layerFrame(state, wide, photo)).toEqual({ middle: { x: 300, y: 150 }, width: 404, height: 104, angle: 0 });
    const turned = layerFrame({ ...state, rotation: 90 }, wide, photo);
    expect([turned.width, turned.height].map(Math.round)).toEqual([104, 404]);
    expect(turned.middle.x).toBeCloseTo(300, 6);
    expect(layerFrame({ ...state, straighten: 10 }, wide, photo).angle).toBe(10);
  });

  test("a corner changes the size as the person sees it, and the opposite corner stays", () => {
    const wide = drawn(1, "rectangle", [0.1, 0.2], [0.5, 0.4]);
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

describe("a text in a photo that is turned or mirrored", () => {
  // Without a browser, every letter is half as wide as it is high, and a line 1.25 times as high.
  const page = globalThis.document;
  const context = {
    font: "",
    measureText(text: string) {
      const size = Number.parseFloat(this.font);
      return { width: (text.length * size) / 2, fontBoundingBoxAscent: size, fontBoundingBoxDescent: size / 4 };
    },
  };
  Object.assign(globalThis, { document: { createElement: () => ({ getContext: () => context }) } });
  afterAll(() => {
    Object.assign(globalThis, { document: page });
  });

  const sheet = { width: 1600, height: 1000 };
  /** Letters of 40 pixels, so a box of 20 pixels for each letter and 50 pixels high. */
  const text = (x: number, y: number, words = "Hallo See"): TextMark => ({
    id: 1,
    tool: "text",
    text: words,
    color: "black",
    font: "plain",
    width: 25,
    points: [{ x: x / sheet.width, y: y / sheet.height }],
  });
  const with_ = (mark: TextMark, change: Partial<EditState> = {}): EditState => ({ ...initialState(), ...change, marks: [mark] });

  type Turn = (state: EditState) => EditState;
  const commands: Record<"mirror" | "flip" | "right" | "left", Turn> = {
    mirror: (state) => flip(state, "x"),
    flip: (state) => flip(state, "y"),
    right: rotateRight,
    left: (state) => rotateRight(rotateRight(rotateRight(state))),
  };
  const opposite = { mirror: "mirror", flip: "flip", right: "left", left: "right" } as const;
  const run = (state: EditState, ...turns: Turn[]) => turns.reduce((state, turn) => keepTexts(state, turn(state), sheet), state);

  /** The box of the text in the picture: its left and top edge and its lengths, and those of the picture. */
  const seen = (state: EditState) => {
    const turned = turnedSize(sheet, state);
    const picture = { width: turned.width * state.crop.width, height: turned.height * state.crop.height };
    const matrix = pictureMatrix(sheet, state, picture);
    const zoom = Math.hypot(matrix.a, matrix.b);
    const frame = layerFrame(state, state.marks[0]!, sheet);
    const middle = toPicture(matrix, frame.middle);
    const [width, height] = [frame.width * zoom, frame.height * zoom];
    return { x: middle.x - width / 2, y: middle.y - height / 2, width, height, picture };
  };
  /** The share of the box that is in the picture. */
  const share = (state: EditState) => {
    const { x, y, width, height, picture } = seen(state);
    const across = Math.max(0, Math.min(x + width, picture.width) - Math.max(x, 0));
    const down = Math.max(0, Math.min(y + height, picture.height) - Math.max(y, 0));
    return (across * down) / (width * height);
  };
  /** What a text that is longer than the picture may lose to know its way back: half a pixel of its width and height. */
  const slack = (state: EditState) => {
    const { width, height } = seen(state);
    return 0.5 / width + 0.5 / height;
  };
  const place = (state: EditState) => {
    const [point] = state.marks[0]!.points;
    return [point!.x * sheet.width, point!.y * sheet.height];
  };
  const near = (found: number[], wanted: number[]) => found.map((value, index) => Math.abs(value - wanted[index]!) < 1e-6);

  test("one that hangs over the left edge hangs over the edge where the left side is now", () => {
    // 180 × 50, with 81 of its width over the left edge.
    const state = with_(text(-81, 300));
    const at = (turn: Turn) => {
      const { x, y } = seen(run(state, turn));
      return [x, y].map(Math.round);
    };
    expect(at(commands.mirror)).toEqual([1501, 300]);
    expect(at(commands.flip)).toEqual([-81, 650]);
    // The top of the turned picture is the old left side. 45 % of the height hang over it, as 45 % of the width did before.
    const { x, y, width, height } = seen(run(state, commands.right));
    expect([y, height]).toEqual([expect.closeTo(-22.5, 6), 50]);
    // As far from the right side as it was from the top, in the room that is left.
    expect(x + width / 2).toBeCloseTo(500 - ((325 - 500) / 475) * 410, 6);
    expect(seen(run(state, commands.left)).y).toBeCloseTo(1600 - 27.5, 6);
  });

  test("as much is seen after every turn at every edge, and the way back leads to the same place", () => {
    const edges = { left: text(-100, 300), right: text(1500, 300), top: text(700, -30), bottom: text(700, 975) };
    const corner = { corner: text(-100, -30), wide: text(-300, 500, "x".repeat(120)) };
    // Longer than the picture is high, and wholly in it: after a quarter turn it covers the width.
    const long = { long: text(20, 500, "x".repeat(70)) };
    for (const [edge, mark] of Object.entries({ ...edges, ...corner, ...long }))
      for (const [name, turn] of Object.entries(commands)) {
        const state = with_(mark);
        const next = run(state, turn);
        const { width, height, picture } = seen(next);
        // A text that is longer than the picture cannot be seen more than the picture has room for.
        const most = Math.min(1, picture.width / width) * Math.min(1, picture.height / height);
        const least = Math.min(share(state), most);
        expect([edge, name, share(next) >= least - slack(next)]).toEqual([edge, name, true]);
        const back = run(next, commands[opposite[name as keyof typeof commands]]);
        expect([edge, name, ...near(place(back), place(state))]).toEqual([edge, name, true, true]);
        const twice = name === "mirror" || name === "flip" ? run(state, turn, turn) : run(state, turn, turn, turn, turn);
        expect([edge, name, ...near(place(twice), place(state))]).toEqual([edge, name, true, true]);
      }
  });

  test("a long text that hangs over an edge keeps what was seen of it after a quarter turn", () => {
    // Texts of 1200, 1400 and 1600 pixels in a picture of 1600 × 1000, with 45 % of one length over each edge.
    for (const letters of [60, 70, 80]) {
      const words = "x".repeat(letters);
      const long = letters * 20;
      const free = (1600 - long) / 2;
      const edges = {
        top: text(free, -22.5, words),
        bottom: text(free, 1000 - 27.5, words),
        left: text(-0.45 * long, 500, words),
        right: text(1600 - 0.55 * long, 500, words),
      };
      for (const [edge, mark] of Object.entries(edges))
        for (const name of ["right", "left"] as const) {
          const state = with_(mark);
          const next = run(state, commands[name]);
          expect([letters, edge, name, share(state)]).toEqual([letters, edge, name, expect.closeTo(0.55, 9)]);
          expect([letters, edge, name, share(next)]).toEqual([letters, edge, name, expect.closeTo(0.55, 9)]);
          const back = run(next, commands[opposite[name]]);
          expect([letters, edge, name, ...near(place(back), place(state))]).toEqual([letters, edge, name, true, true]);
        }
    }
  });

  test("a long series of turns and its opposite end where they began, with a crop and a straightened photo", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    const names = Object.keys(commands) as (keyof typeof commands)[];
    for (let series = 0; series < 2000; series++) {
      const [width, height] = [0.3 + random() * 0.7, 0.3 + random() * 0.7];
      const state = with_(text(random() * 2000 - 200, random() * 1200 - 100, "x".repeat(1 + Math.floor(random() * 90))), {
        crop: { x: random() * (1 - width), y: random() * (1 - height), width, height },
        straighten: series % 2 ? 0 : random() * 20 - 10,
        rotation: ([0, 90, 180, 270] as const)[series % 4]!,
      });
      // A text that is wholly in the picture and no longer than its sides hangs from its corner, which may move it in.
      const { width: long, picture } = seen(state);
      if (share(state) > 1 - 1e-9 && long <= Math.min(picture.width, picture.height)) continue;
      const way = Array.from({ length: 20 }, () => names[Math.floor(random() * 4)]!);
      let there = state;
      for (const name of way) {
        const next = run(there, commands[name]);
        const { width, height, picture } = seen(next);
        const most = Math.min(1, picture.width / width) * Math.min(1, picture.height / height);
        const isLess = share(next) < Math.min(share(there), most) - slack(next);
        expect([series, name, isLess]).toEqual([series, name, false]);
        there = next;
      }
      const back = run(there, ...way.toReversed().map((name) => commands[opposite[name]]));
      expect([series, ...near(place(back), place(state))]).toEqual([series, true, true]);
    }
  });

  test("what a crop cut off stays cut off, and what it left is still there", () => {
    // The crop goes through the first letters: 100 of 180 pixels are left of it.
    const state = with_(text(300, 500), { crop: { x: 0.25, y: 0, width: 0.75, height: 1 } });
    expect(share(state)).toBeCloseTo(8 / 18, 9);
    for (const name of ["mirror", "flip", "right", "left"] as const) {
      const next = run(state, commands[name]);
      expect([name, share(next)]).toEqual([name, expect.closeTo(8 / 18, 9)]);
    }
    // A text that lies behind the crop as a whole does not come back.
    const gone = with_(text(20, 500), { crop: { x: 0.25, y: 0, width: 0.75, height: 1 } });
    for (const turn of Object.values(commands)) expect(share(run(gone, turn))).toBe(0);
  });

  test("a hidden text goes where a shown one goes", () => {
    const hidden = with_({ ...text(-81, 300), hidden: true });
    expect(place(run(hidden, commands.mirror))).toEqual(place(run(with_(text(-81, 300)), commands.mirror)));
  });

  test("an edit that turns the photo back and takes the crop away keeps the text at its edge", () => {
    const turned = run(with_(text(700, 500)), commands.right);
    const dragged = { ...turned, marks: [moveLayer(turned.marks[0]!, 0, 0.6)] };
    const reset = keepTexts(dragged, with_(dragged.marks[0] as TextMark), sheet);
    expect(share(reset)).toBeCloseTo(share(dragged), 6);
    expect(share(dragged)).toBeGreaterThan(0);
  });

  test("one that is wholly in the picture keeps its corner in the photo and is moved in from there", () => {
    for (const turn of Object.values(commands))
      for (const mark of [text(10, 10), text(700, 500), text(1400, 940)]) {
        const state = with_(mark);
        const after = turn(state);
        expect(run(state, turn).marks).toEqual([fitText(after, mark, sheet)]);
      }
  });
});
