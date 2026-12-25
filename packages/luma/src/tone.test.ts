import { describe, expect, test } from "bun:test";
import { type Adjustments, initialState, lookNames, neutralAdjustments } from "./state";
import { effectiveAdjustments, toneOf } from "./tone";

const plain = initialState();
const toned = (adjustments: Partial<Adjustments>, colors: number[][], size = { width: colors.length, height: 1 }) => {
  const pixels = new Uint8ClampedArray(colors.flatMap((color) => (color.length === 4 ? color : [...color, 255])));
  toneOf({ ...plain, adjustments: { ...neutralAdjustments, ...adjustments } }, size)?.(pixels, 0);
  return colors.map((_, index) => [...pixels.slice(index * 4, index * 4 + 3)]);
};

describe("colors", () => {
  test("nothing is calculated when nothing is changed", () => {
    expect(toneOf(plain, { width: 9, height: 9 })).toBeUndefined();
    expect(toneOf({ ...plain, look: "vintage", lookStrength: 0 }, { width: 9, height: 9 })).toBeUndefined();
  });

  test("every look goes from no effect to its full effect with its strength", () => {
    for (const look of lookNames) {
      const full = effectiveAdjustments({ ...plain, look });
      const half = effectiveAdjustments({ ...plain, look, lookStrength: 0.5 });
      expect(effectiveAdjustments({ ...plain, look, lookStrength: 0 })).toEqual(neutralAdjustments);
      for (const key of ["brightness", "contrast", "saturation", "warmth", "vignette", "grain"] as const)
        expect(half[key]).toBeCloseTo((full[key] + neutralAdjustments[key]) / 2, 9);
      if (look !== "original") expect(full).not.toEqual(neutralAdjustments);
    }
    const own = { ...plain, look: "faded" as const, adjustments: { ...neutralAdjustments, brightness: 1.2 } };
    expect(effectiveAdjustments(own).brightness).toBeCloseTo(1.32, 9);
  });

  test("each adjustment does what its name says", () => {
    const color = [120, 80, 60];
    expect(toned({ brightness: 0.5 }, [color])).toEqual([[60, 40, 30]]);
    expect(toned({ brightness: 2 }, [color])).toEqual([[240, 160, 120]]);
    expect(toned({ contrast: 0 }, [color, [0, 0, 0]])).toEqual([
      [128, 128, 128],
      [128, 128, 128],
    ]);
    expect(toned({ saturation: 0 }, [color])).toEqual([[90, 90, 90]]);
    const [warm] = toned({ warmth: 1 }, [[100, 100, 100]]);
    const [cold] = toned({ warmth: -1 }, [[100, 100, 100]]);
    expect(warm![0]!).toBeGreaterThan(warm![2]!);
    expect(cold![0]!).toBeLessThan(cold![2]!);
  });

  test("a part of a picture has the same colors as in the whole picture", () => {
    const state = { ...plain, look: "vintage" as const, adjustments: { ...neutralAdjustments, grain: 0.7, vignette: 0.5 } };
    const size = { width: 700, height: 400 };
    const part = { x: 333, y: 91, width: 250, height: 200 };
    const gray = (length: number) => new Uint8ClampedArray(length * 4).map((_, index) => (index % 4 === 3 ? 255 : 128));
    const whole = gray(size.width * size.height);
    toneOf(state, size)!(whole, 0);
    const alone = gray(part.width * part.height);
    // In two pieces, as the saved file is made.
    const tone = toneOf(state, size, part)!;
    tone(alone.subarray(0, part.width * 80 * 4), 0);
    tone(alone.subarray(part.width * 80 * 4), 80);
    for (let row = 0; row < part.height; row++) {
      const from = ((part.y + row) * size.width + part.x) * 4;
      expect(alone.slice(row * part.width * 4, (row + 1) * part.width * 4)).toEqual(whole.slice(from, from + part.width * 4));
    }
  });

  test("each step of the contrast slider changes something, up to its end", () => {
    const steps = [1.1, 1.3, 1.5, 1.7, 1.9, 2].map((contrast) => toned({ contrast }, [[90, 90, 90]])[0]![0]!);
    expect(steps).toEqual(steps.toSorted((a, b) => b - a));
    expect(new Set(steps).size).toBe(steps.length);
  });

  test("more saturation keeps gray gray, and nearly gray nearly gray", () => {
    expect(toned({ saturation: 2 }, [[128, 128, 128]])).toEqual([[128, 128, 128]]);
    const [near] = toned({ saturation: 1.4 }, [[130, 128, 128]]);
    expect(Math.max(...near!) - Math.min(...near!)).toBeLessThanOrEqual(3);
  });

  test("transparency stays as it is", () => {
    const pixels = new Uint8ClampedArray([10, 20, 30, 0, 200, 100, 50, 77, 200, 100, 50, 255]);
    toneOf({ ...plain, look: "vintage" }, { width: 3, height: 1 })?.(pixels, 0);
    expect([pixels[3], pixels[7], pixels[11]]).toEqual([0, 77, 255]);
    expect([...pixels.slice(4, 5)]).not.toEqual([200]);
  });

  test("a picture in strips is the same as in one piece", () => {
    const size = { width: 40, height: 30 };
    const whole = Uint8ClampedArray.from({ length: 40 * 30 * 4 }, (_, index) => (index * 37) % 256);
    const strips = whole.slice();
    const tone = toneOf({ ...plain, look: "vintage" }, size)!;
    tone(whole, 0);
    for (let top = 0; top < 30; top += 7) {
      const strip = strips.slice(top * 160, (top + 7) * 160);
      tone(strip, top);
      strips.set(strip, top * 160);
    }
    expect(strips).toEqual(whole);
  });

  test("the grain is the same every time and lies at the same place in a small and a large picture", () => {
    const grain = (edge: number) => {
      const pixels = new Uint8ClampedArray(edge * edge * 4).fill(128);
      toneOf({ ...plain, adjustments: { ...neutralAdjustments, grain: 1 } }, { width: edge, height: edge })!(pixels, 0);
      return pixels;
    };
    const small = grain(512);
    expect(grain(512)).toEqual(small);
    const large = grain(2048);
    let difference = 0;
    let strength = 0;
    for (let y = 0; y < 512; y++)
      for (let x = 0; x < 512; x++) {
        let sum = 0;
        for (let pixel = 0; pixel < 16; pixel++) sum += large[((y * 4 + (pixel >> 2)) * 2048 + x * 4 + (pixel & 3)) * 4]!;
        difference += Math.abs(sum / 16 - small[(y * 512 + x) * 4]!);
        strength += Math.abs(small[(y * 512 + x) * 4]! - 128);
      }
    expect(strength / 512 ** 2).toBeGreaterThan(8);
    expect(difference / 512 ** 2).toBeLessThan(1);
  });
});
