import { expect, test } from "bun:test";
import { contrast, rgbOf, SURFACE_DARK, SURFACE_LIGHT } from "../colors";
import { dataColors } from "../palette";
import { eventTone, toneOf, toneStyle } from "./tones";

const HARD = [
  "#000000",
  "#ffffff",
  "#fef08a",
  "#fde047",
  "#a3e635",
  "#00ff00",
  "#0000ff",
  "#ff00ff",
  "#11151b",
  "#808080",
  "#fafafa",
  "#7f1d1d",
];
const against = (a: string, b: string) => contrast(rgbOf(a)!, rgbOf(b)!);

test("text reads on its tint and a dot shows on the page, for every named and every hard color, light and dark", () => {
  for (const color of [...dataColors, ...HARD]) {
    const tone = toneOf(color);
    for (const [theme, page] of [
      ["light", SURFACE_LIGHT],
      ["dark", SURFACE_DARK],
    ] as const) {
      const { fill, hover, ink, dot } = tone[theme];
      expect({ color, theme, ink: against(ink, fill) >= 7 && against(ink, hover) >= 5.9 }).toEqual({ color, theme, ink: true });
      expect({ color, theme, dot: contrast(rgbOf(dot)!, page) >= 3 }).toEqual({ color, theme, dot: true });
    }
  }
});

test("a color that would vanish on the page is gray there and itself on the other one", () => {
  expect(toneOf("#ffffff").light).toBe(toneOf("zinc").light);
  expect(toneOf("#ffffff").dark).not.toBe(toneOf("zinc").dark);
  expect(toneOf("#11151b").dark).toBe(toneOf("zinc").dark);
});

test("a hex color comes before the tone, a busy time is gray, and what is no color falls back", () => {
  expect(eventTone({ color: "#7f1d1d", tone: "cyan" })).toBe(toneOf("#7F1D1D"));
  expect(eventTone({ color: "red; background: url(x)", tone: "cyan" })).toBe(toneOf("cyan"));
  expect(eventTone({ color: "#7f1d1d", busy: true })).toBe(toneOf("zinc"));
  expect(eventTone({})).toBe(toneOf("blue"));
  expect(toneStyle(toneOf("cyan"))).toBe(toneStyle(toneOf("cyan")));
});
