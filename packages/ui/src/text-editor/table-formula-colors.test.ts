/**
 * The six colors of a formula's addresses stay apart for everybody: also with a red-green weakness, beside plain text, and
 * in light and dark. The simulation is the one of Machado, Oliveira and Fernandes (2009) for a complete weakness.
 */
import { expect, test } from "bun:test";

const css = await Bun.file(new URL("../styles/text-editor.css", import.meta.url)).text();

type Color = [number, number, number];
const linear = (hex: string) =>
  [1, 3, 5].map((at) => {
    const value = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as Color;
const times = (rows: Color[], [r, g, b]: Color) => rows.map(([x, y, z]) => x * r + y * g + z * b) as Color;
/** Oklab, in which equal distances look equally far apart. About 2 is the least that an eye can tell. */
const look = (color: Color) => {
  const cones = times(
    [
      [0.4122214708, 0.5363325363, 0.0514459929],
      [0.2119034982, 0.6806995451, 0.1073969566],
      [0.0883024619, 0.2817188376, 0.6299787005],
    ],
    color,
  ).map((value) => Math.cbrt(Math.max(0, value))) as Color;
  return times(
    [
      [0.2104542553, 0.793617785, -0.0040720468],
      [1.9779984951, -2.428592205, 0.4505937099],
      [0.0259040371, 0.7827717662, -0.808675766],
    ],
    cones,
  );
};
const eyes: Record<string, Color[]> = {
  all: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  "without green": [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  "without red": [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
};
const distance = (eye: Color[], one: string, other: string) => {
  const [a, b] = [one, other].map((hex) => look(times(eye, linear(hex)))) as [Color, Color];
  return Math.hypot(...a.map((value, at) => value - b[at]!)) * 100;
};
const light = (hex: string) => times([[0.2126, 0.7152, 0.0722]], linear(hex))[0]!;
const contrast = (one: string, other: string) => {
  const [dark, bright] = [light(one), light(other)].sort((a, b) => a - b);
  return (bright! + 0.05) / (dark! + 0.05);
};

for (const [theme, ground, text] of [
  ["light", "#ffffff", "#18181b"],
  ["dark", "#11151b", "#fafafa"],
] as const)
  test(`the colors of addresses can be told apart and read, ${theme}`, () => {
    const named = [1, 2, 3, 4, 5, 6].map((color) => {
      const frames = [...css.matchAll(new RegExp(`--k2b-ste-reference-${color}: (#\\w{6})`, "g"))].map((match) => match[1]!);
      const words = [...css.matchAll(new RegExp(`highlight\\(k2b-ste-reference-${color}\\) \\{ color: (#\\w{6})`, "g"))].map(
        (match) => match[1]!,
      );
      // The words and the frames have the same colors, which the browser cannot take from one place.
      expect(words).toEqual(frames);
      expect(frames).toHaveLength(2);
      return frames[theme === "light" ? 0 : 1]!;
    });
    for (const color of named) expect(contrast(color, ground)).toBeGreaterThan(4.5);
    const all = [...named, text];
    for (const [name, eye] of Object.entries(eyes))
      for (const [index, one] of all.entries())
        for (const other of all.slice(index + 1))
          expect({ name, one, other, apart: distance(eye, one, other) > 9 }).toEqual({ name, one, other, apart: true });
  });
