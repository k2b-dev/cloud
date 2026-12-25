import type { Photo } from "./photo";
import { releaseCanvas, render } from "./render";
import { type Adjustments, type EditState, initialState } from "./state";

export type SuggestedAdjustments = Pick<Adjustments, "brightness" | "contrast" | "saturation" | "warmth">;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Measures pixels and gives values for four adjustments. Mostly transparent pixels do not count. */
export const suggestFrom = (pixels: Uint8ClampedArray): SuggestedAdjustments => {
  const levels = new Uint32Array(256);
  let red = 0;
  let blue = 0;
  let saturation = 0;
  let count = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    if (pixels[at + 3]! < 128) continue;
    const r = pixels[at]!;
    const g = pixels[at + 1]!;
    const b = pixels[at + 2]!;
    const most = Math.max(r, g, b);
    levels[Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)]!++;
    red += r;
    blue += b;
    saturation += most ? (most - Math.min(r, g, b)) / most : 0;
    count++;
  }
  if (count === 0) return { brightness: 1, contrast: 1, saturation: 1, warmth: 0 };
  /** The brightness, 0 to 1, below which this share of the pixels lies. */
  const levelAt = (share: number) => {
    let below = 0;
    const level = levels.findIndex((pixelsAtLevel) => {
      below += pixelsAtLevel;
      return below >= share * count;
    });
    return level / 255;
  };
  const range = Math.max(0.2, levelAt(0.99) - levelAt(0.01));
  // Whole steps of a hundredth, as a slider has them.
  const step = (value: number, min: number, max: number) => clamp(Math.round(value), min, max) / 100;
  return {
    brightness: 1 + step((0.46 - levelAt(0.5)) * 80, -30, 30),
    contrast: 1 + step((0.9 / range - 1) * 60, -20, 30),
    saturation: 1 + step((0.3 - saturation / count) * 80, -20, 20),
    warmth: step(((blue - red) / count / 255) * 120, -20, 20),
  };
};

/**
 * "Auto": looks at the visible part of the photo without any adjustment and suggests values. It changes nothing itself;
 * the values are ordinary adjustments that a person can move further. The same photo and crop always give the same values.
 */
export const suggestAdjustments = (photo: Photo, { crop, rotation, straighten, flipX, flipY }: EditState): SuggestedAdjustments => {
  const canvas = document.createElement("canvas");
  try {
    const source = { ...photo.preview, placed: undefined };
    for (const _ of render(source, { ...initialState(), crop, rotation, straighten, flipX, flipY }, { canvas, maxEdge: 256 }));
    const context = canvas.getContext("2d");
    return suggestFrom(context?.getImageData(0, 0, canvas.width, canvas.height).data ?? new Uint8ClampedArray());
  } finally {
    releaseCanvas(canvas);
  }
};
