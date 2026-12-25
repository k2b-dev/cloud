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

test("a color is read as CSS writes it, the whole field and nothing inside other text", () => {
  // what the page read before, and still reads as the same color
  for (const text of [
    "12, 30, 40",
    "12,30,40",
    "12 30 40",
    "  12 ,  30 , 40  ",
    "12, 30 40",
    "012, 030, 040",
    "+12, 30, 40",
    "rgb(12, 30, 40)",
    "RGB(12,30,40)",
    "rgb(12 30 40)",
    "rgb( 12, 30, 40 );",
    "rgba(12, 30, 40)",
    "rgba(12, 30, 40, 0.5)",
    "rgb(12 30 40 / 50%)",
    "rgb(12 30 40/.5)",
  ])
    expect(parseRgb(text), text).toEqual([12, 30, 40]);
  // percent and decimals, rounded
  expect(parseRgb("12.5, 30, 40")).toEqual([13, 30, 40]);
  expect(parseRgb("rgb(.4 254.6 0)")).toEqual([0, 255, 0]);
  expect(parseRgb("rgb(100%, 0%, 50%)")).toEqual([255, 0, 128]);
  for (const text of [
    "217, 91%, 60%",
    "217,91,60",
    "217 91% 60%",
    "hsl(217, 91%, 60%)",
    "HSL(217deg 91% 60%);",
    "217deg, 91%, 60%",
    "hsla(217, 91%, 60%, 0.3)",
    "hsl(217 91% 60% / 30%)",
  ])
    expect(parseHsl(text), text).toEqual([217, 91, 60]);
  expect(parseHsl("217.2, 91%, 60%")).toEqual([217.2, 91, 60]);
  expect(parseHsl("217.2, 91.2%, 59.8%")).toEqual([217.2, 91.2, 59.8]);
  expect(parseHsl("hsl(.5 100% 50%)")).toEqual([0.5, 100, 50]);
  expect(parseHsl("360, 100%, 100%")).toEqual([360, 100, 100]);
  expect(hslToRgb(217.2, 91, 60)).toEqual([60, 131, 246]);
});

test("a value outside its range or a text that is more or less than a color is no color", () => {
  for (const text of [
    "255.6, 0, 0",
    "0, 0, 101%",
    "-12, 30, 40",
    "12, 30",
    "12, 30, 40, 50",
    "rgb(12, 30, 40 50)",
    "rgb(12,, 30, 40)",
    "rgb(12, 30, 40",
    "rgb(rgb(12, 30, 40))",
    "hsl(12, 30, 40)",
    "color 12, 30, 40",
    "12, 30, 40 px",
    "12. 30, 40",
    "1,5, 30, 40",
    "12deg, 30, 40",
  ])
    expect(parseRgb(text), text).toBeNull();
  for (const text of [
    "100, 100.1%, 50%",
    "360.5, 50%, 50%",
    "-10, 50%, 50%",
    "370, 50%, 50%",
    "50%, 50%, 50%",
    "0.5turn 50% 50%",
    "217, 91px, 60",
    "1 2 3 4",
  ])
    expect(parseHsl(text), text).toBeNull();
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
