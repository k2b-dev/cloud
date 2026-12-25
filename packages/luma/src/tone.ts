import type { Area, Size } from "./geometry";
import { type Adjustments, type EditState, type Look, neutralAdjustments } from "./state";

const looks: Record<Look, Partial<Adjustments>> = {
  original: {},
  vivid: { contrast: 1.15, saturation: 1.25 },
  soft: { contrast: 0.85, brightness: 1.05, warmth: 0.08 },
  mono: { saturation: 0, contrast: 1.1 },
  warm: { warmth: 0.24, saturation: 1.05 },
  cool: { warmth: -0.2, saturation: 0.95 },
  "mono-hard": { saturation: 0, contrast: 1.45, vignette: 0.25 },
  faded: { contrast: 0.75, saturation: 0.78, brightness: 1.12 },
  vintage: { warmth: 0.45, saturation: 0.75, contrast: 1.12, vignette: 0.6, grain: 0.45 },
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** A look is nothing but a set of adjustments, added to the person's own by its strength. */
export const effectiveAdjustments = ({ adjustments, look, lookStrength }: EditState): Adjustments => {
  const add = (key: keyof Adjustments, min: number, max: number) =>
    clamp(adjustments[key] + ((looks[look][key] ?? neutralAdjustments[key]) - neutralAdjustments[key]) * lookStrength, min, max);
  return {
    brightness: add("brightness", 0, 2),
    contrast: add("contrast", 0, 2),
    saturation: add("saturation", 0, 2),
    warmth: add("warmth", -1, 1),
    vignette: add("vignette", 0, 1),
    grain: add("grain", 0, 1),
  };
};

// Every curve below takes and gives 0 to 1.

const sCurve = (value: number) => (value <= 0.5 ? 2 * value * value : 1 - 2 * (1 - value) ** 2);
const contrastCurve = (value: number, contrast: number) => {
  if (contrast <= 1) return 0.5 + (value - 0.5) * contrast;
  // The first half of the way blends into one S curve, the second half into the curve of that curve.
  const way = (contrast - 1) * 2;
  const once = sCurve(value);
  return way <= 1 ? value + (once - value) * way : once + (sCurve(once) - once) * (way - 1);
};

/** Soft light of a warm or a cold color, for red, green and blue. */
const warmLight = [255 / 255, 154 / 255, 60 / 255] as const;
const coldLight = [60 / 255, 140 / 255, 255 / 255] as const;
const warmthCurve = (value: number, warmth: number, channel: 0 | 1 | 2) => {
  const light = (warmth > 0 ? warmLight : coldLight)[channel];
  const lifted = value <= 0.25 ? ((16 * value - 12) * value + 4) * value : Math.sqrt(value);
  const lit = light <= 0.5 ? value - (1 - 2 * light) * value * (1 - value) : value + (2 * light - 1) * (lifted - value);
  return value + (lit - value) * Math.abs(warmth);
};

/** Values between two table entries are closer together than one of the 256 levels a picture can store. */
const steps = 4096;
const table = (size: number, curve: (value: number) => number) =>
  Float32Array.from({ length: size }, (_, index) => clamp(curve(index / (size - 1)), 0, 1));

const grainCells = 64;
/** The same grain on every device and in every run: a fixed sequence, softened by averaging 16 values for each cell. */
const grainTile = /* @__PURE__ */ (() => {
  const cells = new Float32Array(grainCells * grainCells);
  let seed = 0x6d2b79f5;
  for (let y = 0; y < grainCells * 4; y++)
    for (let x = 0; x < grainCells * 4; x++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const cell = (y >> 2) * grainCells + (x >> 2);
      cells[cell] = (cells[cell] ?? 0) + (seed >>> 24) / 255 / 16;
    }
  return cells;
})();
const grainAt = (column: number, row: number) => grainTile[(row % grainCells) * grainCells + (column % grainCells)] ?? 0;
/** The long edge of every picture shows this many cells, so the grain does not depend on the number of pixels. */
const cellsOnLongEdge = 256;

/** How much light the vignette leaves in each column of a row from `left` on. 0.5 is the distance from the middle to an edge. */
const vignetteRow = (row: Float32Array, left: number, y: number, { width, height }: Size, vignette: number) => {
  const distanceY = (y + 0.5) / height - 0.5;
  for (let x = 0; x < row.length; x++) {
    const distanceX = (left + x + 0.5) / width - 0.5;
    const distance = Math.sqrt(distanceX * distanceX + distanceY * distanceY);
    row[x] = 1 - vignette * clamp((distance - 0.225) / 0.275, 0, 1);
  }
};

/** How far the grain moves each column of a row from `from` on: negative is darker, positive is lighter. */
const grainRow = (row: Float32Array, from: number, y: number, { width, height }: Size, grain: number) => {
  const cellsPerPixel = cellsOnLongEdge / Math.max(width, height);
  const cellY = (y + 0.5) * cellsPerPixel;
  const above = Math.floor(cellY);
  const mixed = (column: number) => grainAt(column, above) + (grainAt(column, above + 1) - grainAt(column, above)) * (cellY - above);
  let column = Math.floor((from + 0.5) * cellsPerPixel);
  let left = mixed(column);
  let right = mixed(column + 1);
  for (let x = 0; x < row.length; x++) {
    const cellX = (from + x + 0.5) * cellsPerPixel;
    while (cellX >= column + 1) {
      column++;
      left = right;
      right = mixed(column + 1);
    }
    row[x] = (2 * (left + (right - left) * (cellX - column)) - 1) * grain;
  }
};

type Curves = {
  /** Brightness and contrast, for each of the 256 levels. */
  light: Float32Array;
  saturation: number;
  warmRed?: Float32Array;
  warmGreen?: Float32Array;
  warmBlue?: Float32Array;
};

/**
 * The inner loop, which runs for every pixel. It is a function of its own without a closure, because browsers then compile
 * it once and keep it. Each pixel is one number, with alpha in the highest and red in the lowest byte.
 */
const toneRow = (
  pixels: Uint32Array,
  start: number,
  width: number,
  { light, saturation, warmRed, warmGreen, warmBlue }: Curves,
  kept: Float32Array | undefined,
  grain: Float32Array | undefined,
) => {
  for (let x = 0; x < width; x++) {
    const pixel = pixels[start + x]!;
    let red = light[pixel & 255]!;
    let green = light[(pixel >>> 8) & 255]!;
    let blue = light[(pixel >>> 16) & 255]!;
    if (saturation !== 1) {
      const gray = 0.3 * red + 0.59 * green + 0.11 * blue;
      red = gray + (red - gray) * saturation;
      green = gray + (green - gray) * saturation;
      blue = gray + (blue - gray) * saturation;
      red = red < 0 ? 0 : red > 1 ? 1 : red;
      green = green < 0 ? 0 : green > 1 ? 1 : green;
      blue = blue < 0 ? 0 : blue > 1 ? 1 : blue;
    }
    if (warmRed && warmGreen && warmBlue) {
      red = warmRed[(red * (steps - 1) + 0.5) | 0]!;
      green = warmGreen[(green * (steps - 1) + 0.5) | 0]!;
      blue = warmBlue[(blue * (steps - 1) + 0.5) | 0]!;
    }
    if (kept) {
      const share = kept[x]!;
      red *= share;
      green *= share;
      blue *= share;
    }
    if (grain) {
      // Strongest in the middle tones; black and white stay as they are.
      const strength = grain[x]!;
      red += strength * (red < 0.5 ? red : 1 - red);
      green += strength * (green < 0.5 ? green : 1 - green);
      blue += strength * (blue < 0.5 ? blue : 1 - blue);
    }
    pixels[start + x] =
      (pixel & 0xff000000) | (((blue * 255 + 0.5) | 0) << 16) | (((green * 255 + 0.5) | 0) << 8) | ((red * 255 + 0.5) | 0);
  }
};

/** Changes the color values of some full rows, which start at row `top` of what is drawn. Transparency stays as it is. */
export type Tone = (pixels: Uint8ClampedArray, top: number) => void;

/**
 * The color calculation of a state for a picture of this size, or nothing when the state leaves all colors alone. With
 * `drawn`, only this part of the picture is calculated, with the values that it has in the whole one.
 */
export const toneOf = (state: EditState, size: Size, drawn: Area = { x: 0, y: 0, ...size }): Tone | undefined => {
  const { brightness, contrast, saturation, warmth, vignette, grain } = effectiveAdjustments(state);
  if (brightness === 1 && contrast === 1 && saturation === 1 && warmth === 0 && vignette === 0 && grain === 0) return undefined;
  const warm = (channel: 0 | 1 | 2) => table(steps, (value) => warmthCurve(value, warmth, channel));
  const curves: Curves = {
    light: table(256, (value) => contrastCurve(Math.min(1, value * brightness), contrast)),
    saturation,
    ...(warmth === 0 ? {} : { warmRed: warm(0), warmGreen: warm(1), warmBlue: warm(2) }),
  };
  const kept = vignette > 0 ? new Float32Array(drawn.width) : undefined;
  const noise = grain > 0 ? new Float32Array(drawn.width) : undefined;
  return ({ buffer, byteOffset, byteLength }, top) => {
    const pixels = new Uint32Array(buffer, byteOffset, byteLength / 4);
    for (let start = 0, y = drawn.y + top; start < pixels.length; start += drawn.width, y++) {
      if (kept) vignetteRow(kept, drawn.x, y, size, vignette);
      if (noise) grainRow(noise, drawn.x, y, size, grain);
      toneRow(pixels, start, drawn.width, curves, kept, noise);
    }
  };
};
