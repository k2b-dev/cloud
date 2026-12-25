import { expect, test } from "bun:test";
import { suggestFrom } from "./auto";

const pixels = (...colors: number[][]) => new Uint8ClampedArray(colors.flat());

test("a dark, flat and bluish photo gets more light, contrast and warmth", () => {
  const dark = pixels(...Array.from({ length: 100 }, (_, index) => [20 + index / 10, 25 + index / 10, 32 + index / 10, 255]));
  expect(suggestFrom(dark)).toEqual({ brightness: 1.28, contrast: 1.3, saturation: 0.98, warmth: 0.06 });
});

test("a balanced photo stays nearly as it is, and transparent pixels do not count", () => {
  const balanced = Array.from({ length: 256 }, (_, level) => [level, level * 0.72, level * 0.7, 255]);
  const values = suggestFrom(pixels(...balanced));
  expect(Math.abs(values.brightness - 1)).toBeLessThan(0.12);
  expect(suggestFrom(pixels(...balanced, ...Array.from({ length: 900 }, () => [255, 0, 0, 10])))).toEqual(values);
  expect(suggestFrom(pixels([9, 9, 9, 0]))).toEqual({ brightness: 1, contrast: 1, saturation: 1, warmth: 0 });
});
