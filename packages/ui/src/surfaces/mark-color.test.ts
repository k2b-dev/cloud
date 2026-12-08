import { expect, test } from "bun:test";
import { contrast, rgbOf, SURFACE_DARK, SURFACE_LIGHT } from "../v2/colors";
import { markColorOf } from "./mark-color";
import { PERSON_COLORS, personMarkColorOf } from "./person-color";

// Tag, status and priority colors as apps store them, the lightest and darkest of them included.
const stored = ["#3730a3", "#1e1b4b", "#eab308", "#a1a1aa", "#06b6d4", "#10b981", "#ef4444", "#3b82f6", "#6b7280", "#ffffff", "#000000"];
const sidesOf = (mark: string) => {
  const pair = /^light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)$/.exec(mark);
  return pair ? [pair[1]!, pair[2]!] : [mark, mark];
};

test("a mark keeps 3:1 against the light and the dark surface", () => {
  for (const color of stored) {
    const [light, dark] = sidesOf(markColorOf(color));
    expect({ color, light: contrast(rgbOf(light!)!, SURFACE_LIGHT) >= 3 }).toEqual({ color, light: true });
    expect({ color, dark: contrast(rgbOf(dark!)!, SURFACE_DARK) >= 3 }).toEqual({ color, dark: true });
  }
});

test("a color that keeps 3:1 on both surfaces stays as it is, and a side that keeps it keeps its color", () => {
  expect(markColorOf("#ef4444")).toBe("#ef4444");
  // indigo is dark enough for the light surface, so only its dark side lightens
  expect(sidesOf(markColorOf("#3730a3"))[0]).toBe("#3730a3");
  // yellow is light enough for the dark surface, so only its light side darkens
  expect(sidesOf(markColorOf("#eab308"))[1]).toBe("#eab308");
});

test("a person hue takes its person pair, and anything but a hex stays as it is", () => {
  for (const hue of PERSON_COLORS) expect(markColorOf(hue)).toBe(personMarkColorOf(hue));
  for (const other of ["var(--k2-blue)", "light-dark(#000, #fff)", "blue", ""]) expect(markColorOf(other)).toBe(other);
});
