import { expect, test } from "bun:test";
import { contrast, hexToRgb, hslToRgb, luminance, parseHsl, parseRgb, rgbToHex, rgbToHsl, shownRatio } from "./convert";
import { colorMessages } from "./messages";

test("the German catalog is complete, and de-CH reads it", () => {
  expect(colorMessages.check()).toEqual([]);
  expect(colorMessages.resolve(["de"]).t.invalidHex).toBe("Gib einen gültigen HEX-Wert an.");
  expect(colorMessages.resolve(["de-CH"]).locale).toBe("de");
});

test("a color keeps its value between HEX, RGB and HSL", () => {
  expect(hexToRgb("#3b82f6")).toEqual([59, 130, 246]);
  expect(rgbToHex(59, 130, 246)).toBe("#3b82f6");
  expect(rgbToHsl(59, 130, 246)).toEqual([217, 91, 60]);
  expect(hslToRgb(0, 100, 50)).toEqual([255, 0, 0]);
  expect(parseRgb("59, 130, 246")).toEqual([59, 130, 246]);
  expect(parseHsl("217, 91%, 60%")).toEqual([217, 91, 60]);
});

test("an unreadable color is no color", () => {
  expect(hexToRgb("#12345z")).toBeNull();
  expect(parseRgb("300, 0, 0")).toBeNull();
  expect(parseHsl("blue")).toBeNull();
  // not the colour of the digits that are left of a longer or a negative number
  for (const text of ["1000, 0, 0", "0, 0, 2550", "-5, 0, 0"]) expect(parseRgb(text)).toBeNull();
  expect(parseHsl("1217, 91%, 60%")).toBeNull();
  expect(parseRgb("rgb(1, 2, 3)")).toEqual([1, 2, 3]);
  expect(parseHsl("hsl(217, 91%, 60%)")).toEqual([217, 91, 60]);
});

test("the contrast follows WCAG: black on white is 21 : 1, a mid blue reaches AA on white only", () => {
  expect(contrast(luminance([0, 0, 0]), 1).ratio).toBeCloseTo(21, 5);
  expect(contrast(luminance([255, 255, 255]), 1)).toEqual({ ratio: 1, grade: null });
  // #2563eb: 5.17 : 1 on white (AA), 4.06 : 1 on black (below AA)
  expect(contrast(luminance([37, 99, 235]), 1).grade).toBe("AA");
  expect(contrast(luminance([37, 99, 235]), 0).grade).toBeNull();
});

test("a shown ratio never reads as a level the color does not reach", () => {
  expect(shownRatio(3.678)).toBe(3.7);
  // #777777 on white: 4.478 : 1
  expect(shownRatio(contrast(luminance([119, 119, 119]), 1).ratio)).toBeCloseTo(4.4, 5);
  expect(shownRatio(6.96)).toBeCloseTo(6.9, 5);
  expect(shownRatio(21)).toBe(21);
});
