import { describe, expect, test } from "bun:test";
import { largestCrop, moveCrop, resizeCrop } from "./crop";
import { fitEdge, flip, outputSize, pictureMatrix, rotateRight, toPhoto, toPicture } from "./geometry";
import { type EditState, initialState } from "./state";

const photo = { width: 1600, height: 1067 };
const plain = initialState();
const edited: EditState = {
  ...plain,
  straighten: 7,
  flipX: true,
  crop: { x: 0.1, y: 0.2, width: 0.6, height: 0.5 },
  aspect: { width: 16, height: 9 },
};

describe("size and place", () => {
  test("the picture has the pixels of the crop, and only a limit makes it smaller", () => {
    expect(outputSize({ width: 8000, height: 6000 }, plain)).toEqual({ width: 8000, height: 6000 });
    expect(outputSize({ width: 8000, height: 6000 }, plain, 400)).toEqual({ width: 400, height: 300 });
    expect(outputSize({ width: 80, height: 60 }, plain, 400)).toEqual({ width: 80, height: 60 });
    expect(outputSize(photo, { rotation: 90, crop: { x: 0, y: 0, width: 0.5, height: 1 } })).toEqual({ width: 534, height: 1600 });
    expect(outputSize({ width: 5000, height: 1 }, plain, 100)).toEqual({ width: 100, height: 1 });
  });

  test("a width, a height or both limit the picture exactly, without distorting or enlarging it", () => {
    const size = (picture: { width: number; height: number }, limit: Parameters<typeof fitEdge>[1]) =>
      outputSize(picture, plain, fitEdge(picture, limit));
    expect(size(photo, {})).toEqual(photo);
    expect(size(photo, { edge: 800 })).toEqual({ width: 800, height: 534 });
    expect(size(photo, { width: 800 })).toEqual({ width: 800, height: 534 });
    expect(size(photo, { height: 600 })).toEqual({ width: 900, height: 600 });
    expect(size(photo, { width: 800, height: 400 })).toEqual({ width: 600, height: 400 });
    expect(size(photo, { width: 500, height: 900 })).toEqual({ width: 500, height: 333 });
    expect(size(photo, { width: 5000, height: 5000 })).toEqual(photo);
    expect(size({ width: 1067, height: 1600 }, { width: 800 })).toEqual({ width: 800, height: 1200 });
    expect(size({ width: 5000, height: 1 }, { width: 100, height: 1 })).toEqual({ width: 100, height: 1 });
    // Every width and height of pictures in many shapes comes out as it was asked for, and the other length keeps the shape.
    const wrong: string[] = [];
    for (const [width, height] of [
      [1600, 1067],
      [1067, 1600],
      [997, 991],
      [1000, 1000],
      [1999, 7],
      [13, 1777],
    ] as const) {
      for (let limit = 1; limit <= width; limit++) {
        const made = size({ width, height }, { width: limit });
        if (made.width !== limit || Math.abs(made.height - Math.max(1, (limit * height) / width)) > 0.5001)
          wrong.push(`${width} × ${height}, width ${limit}: ${made.width} × ${made.height}`);
      }
      for (let limit = 1; limit <= height; limit++) {
        const made = size({ width, height }, { height: limit });
        if (made.height !== limit || Math.abs(made.width - Math.max(1, (limit * width) / height)) > 0.5001)
          wrong.push(`${width} × ${height}, height ${limit}: ${made.width} × ${made.height}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("a pointer comes back to its place through every rotation", () => {
    for (const rotation of [0, 90, 180, 270] as const) {
      const matrix = pictureMatrix(photo, { ...edited, rotation }, { width: 800, height: 600 });
      const back = toPhoto(matrix, toPicture(matrix, { x: 1200, y: 600 }));
      expect(back.x).toBeCloseTo(1200, 8);
      expect(back.y).toBeCloseTo(600, 8);
    }
  });

  test("a quarter turn keeps whole pixels", () => {
    expect(pictureMatrix(photo, { ...plain, rotation: 90 }, { width: 1067, height: 1600 })).toEqual({
      a: 0,
      b: 1,
      c: -1,
      d: 0,
      e: 1067,
      f: 0,
    });
  });

  test("a straightened photo has no empty corner", () => {
    for (const size of [photo, { width: 20_000, height: 60 }, { width: 1, height: 1 }])
      for (const straighten of [-45, -10, 0.5, 45]) {
        const matrix = pictureMatrix(size, { ...plain, straighten }, size);
        for (const x of [0, size.width])
          for (const y of [0, size.height]) {
            const corner = toPhoto(matrix, { x, y });
            expect(corner.x).toBeWithin(-1e-6, size.width + 1e-6);
            expect(corner.y).toBeWithin(-1e-6, size.height + 1e-6);
          }
      }
  });

  test("turning and mirroring move the picture as a whole, also when it is straightened and cropped", () => {
    // A place in the photo, seen in the picture before and after. Shares of the picture do not depend on its size.
    const seen = (state: EditState) => {
      const size = outputSize({ width: 16_000, height: 10_670 }, state);
      const { x, y } = toPicture(pictureMatrix({ width: 16_000, height: 10_670 }, state, size), { x: 5000, y: 4000 });
      return { x: x / size.width, y: y / size.height };
    };
    const before = seen(edited);
    const expectPlace = (state: EditState, x: number, y: number) => {
      expect(seen(state).x).toBeCloseTo(x, 6);
      expect(seen(state).y).toBeCloseTo(y, 6);
    };
    expectPlace(flip(edited, "x"), 1 - before.x, before.y);
    expectPlace(flip(edited, "y"), before.x, 1 - before.y);
    expectPlace(rotateRight(edited), 1 - before.y, before.x);
    let turned = edited;
    for (let turn = 0; turn < 4; turn++) turned = rotateRight(turned);
    expectPlace(turned, before.x, before.y);
    expect(turned.aspect).toEqual(edited.aspect);
    expect(rotateRight(edited).aspect).toEqual({ width: 9, height: 16 });
  });
});

describe("crop", () => {
  const shape = (size: { width: number; height: number }, { width, height }: { width: number; height: number }) =>
    (width * size.width) / (height * size.height);

  test("the largest crop of a shape touches two edges and stands in the middle", () => {
    expect(largestCrop(photo, "free")).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    expect(largestCrop(photo, "original")).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    for (const aspect of [
      { width: 1, height: 1 },
      { width: 16, height: 9 },
      { width: 9, height: 16 },
    ])
      for (const size of [photo, { width: 20_000, height: 60 }]) {
        const crop = largestCrop(size, aspect);
        expect(shape(size, crop)).toBeCloseTo(aspect.width / aspect.height, 6);
        expect(Math.max(crop.width, crop.height)).toBe(1);
        expect(crop.x + crop.width / 2).toBeCloseTo(0.5, 9);
      }
  });

  test("dragging a corner keeps the opposite one, the shape and the photo's edges", () => {
    const start = { x: 0.2, y: 0.3, width: 0.4, height: 0.4 };
    for (const corner of ["nw", "ne", "sw", "se"] as const)
      for (const aspect of ["free", "original", { width: 4, height: 5 }] as const)
        for (const [dx, dy] of [
          [0.1, 0.05],
          [-0.3, 0.2],
          [5, 5],
          [-5, -5],
          [0, -0.11],
        ] as const) {
          const crop = resizeCrop(start, photo, aspect, corner, dx, dy);
          const fixedX = corner.endsWith("e") ? crop.x - start.x : crop.x + crop.width - start.x - start.width;
          const fixedY = corner.startsWith("s") ? crop.y - start.y : crop.y + crop.height - start.y - start.height;
          expect(fixedX).toBeCloseTo(0, 9);
          expect(fixedY).toBeCloseTo(0, 9);
          expect(crop.x).toBeWithin(-1e-9, 1);
          expect(crop.y).toBeWithin(-1e-9, 1);
          expect(crop.x + crop.width).toBeLessThanOrEqual(1 + 1e-9);
          expect(crop.y + crop.height).toBeLessThanOrEqual(1 + 1e-9);
          expect(Math.min(crop.width, crop.height)).toBeGreaterThan(0.01);
          if (aspect !== "free") expect(shape(photo, crop)).toBeCloseTo(aspect === "original" ? 1600 / 1067 : 0.8, 6);
        }
  });

  test("dragging an edge changes one length of a free crop, up to the photo's edge", () => {
    const start = { x: 0.2, y: 0.3, width: 0.4, height: 0.4 };
    const drag = (handle: "n" | "e" | "s" | "w") => resizeCrop(start, photo, "free", handle, 0.1, 0.1);
    expect(drag("n")).toMatchObject({ x: 0.2, y: expect.closeTo(0.4, 9), width: 0.4, height: expect.closeTo(0.3, 9) });
    expect(drag("e")).toMatchObject({ x: 0.2, y: 0.3, width: expect.closeTo(0.5, 9), height: 0.4 });
    expect(drag("s")).toMatchObject({ x: 0.2, y: 0.3, width: 0.4, height: expect.closeTo(0.5, 9) });
    expect(drag("w")).toMatchObject({ x: expect.closeTo(0.3, 9), y: 0.3, width: expect.closeTo(0.3, 9), height: 0.4 });
    expect(resizeCrop(start, photo, "free", "w", -5, 5)).toEqual({ x: 0, y: 0.3, width: expect.closeTo(0.6, 9), height: 0.4 });
  });

  test("a crop of a one pixel high photo keeps its pixel", () => {
    expect(resizeCrop(largestCrop({ width: 900, height: 1 }, "free"), { width: 900, height: 1 }, "free", "se", -0.5, -0.9)).toEqual({
      x: 0,
      y: 0,
      width: 0.5,
      height: 1,
    });
  });

  test("moving stops at the edge", () => {
    expect(moveCrop({ x: 0.2, y: 0.3, width: 0.4, height: 0.4 }, 5, -5)).toEqual({ x: 0.6, y: 0, width: 0.4, height: 0.4 });
  });
});
