import type { PdfPicturePlace } from "../../src/pdf";
import { type Color, QUARTERS } from "./pictures";
import type { Picture } from "./poppler";

/** Checks pages with the picture of `pictures.ts` dot by dot, whichever program drew them. */

export type Place = Required<PdfPicturePlace>;
type Size = { width: number; height: number };

/** A place on each page that nothing in the collection covers. */
export const placesFor = (pages: readonly Size[]): Place[] =>
  pages.map(({ width, height }, index) => ({
    page: index + 1,
    x: width * 0.58,
    y: height * 0.03,
    width: width * 0.35,
    height: height * 0.14,
  }));

const colorAt = ({ width, pixels }: Picture, x: number, y: number): Color => {
  const at = (Math.floor(y) * width + Math.floor(x)) * 3;
  return [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!];
};
export const apart = (a: Color, b: Color) => Math.max(...a.map((value, i) => Math.abs(value - b[i]!)));

const MIDDLES = [
  [0.25, 0.25],
  [0.75, 0.25],
  [0.25, 0.75],
  [0.75, 0.75],
] as const;
/** The colors in the middle of the four quarters of a place: top left, top right, bottom left, bottom right. */
export const quartersAt = (drawn: Picture, { width }: Size, place: Place): Color[] => {
  const scale = drawn.width / width;
  return MIDDLES.map(([across, down]) => colorAt(drawn, (place.x + place.width * across) * scale, (place.y + place.height * down) * scale));
};
/** The position of the color that is nearest, for colors that a reader converts in its own way. */
export const nearest = (color: Color, list: readonly Color[] = QUARTERS) => {
  const distances = list.map((other) => apart(color, other));
  return distances.indexOf(Math.min(...distances));
};

/** What is wrong around the places of a page that got the picture. At the edge of a place readers mix the colors of 2 dots. */
export const wrongAround = (before: Picture, after: Picture, page: Size, places: readonly Place[]): string[] => {
  if (before.width !== after.width || before.height !== after.height) return ["the page has another size"];
  const scale = after.width / page.width;
  const boxes = places.map((place) => ({
    left: place.x * scale - 2,
    top: place.y * scale - 2,
    right: (place.x + place.width) * scale + 1,
    bottom: (place.y + place.height) * scale + 1,
  }));
  let changed = 0;
  for (let y = 0, at = 0; y < after.height; y++)
    for (let x = 0; x < after.width; x++, at += 3) {
      const [a, b] = [before.pixels, after.pixels];
      if (a[at] === b[at] && a[at + 1] === b[at + 1] && a[at + 2] === b[at + 2]) continue;
      if (!boxes.some((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)) changed++;
    }
  return changed > 0 ? [`${changed} dots outside the picture changed`] : [];
};

/** What is wrong with the picture itself. `hole`: it covers nothing in its middle. */
export const wrongInside = (
  before: Picture,
  after: Picture,
  page: Size,
  places: readonly Place[],
  { hole = false, tolerance = 3 } = {},
): string[] => {
  const wrong: string[] = [];
  const scale = after.width / page.width;
  for (const place of places) {
    for (const [index, color] of quartersAt(after, page, place).entries())
      if (apart(color, QUARTERS[index]!) > tolerance) wrong.push(`quarter ${index + 1} is ${color}`);
    const middle = [(place.x + place.width / 2) * scale, (place.y + place.height / 2) * scale] as const;
    if (hole && apart(colorAt(after, ...middle), colorAt(before, ...middle)) > tolerance) wrong.push("the middle is covered");
    // The picture reaches into each of its corners.
    for (const [index, [across, down]] of MIDDLES.entries()) {
      const x = place.x * scale + (across < 0.5 ? 2.5 : place.width * scale - 2.5);
      const y = place.y * scale + (down < 0.5 ? 2.5 : place.height * scale - 2.5);
      const color = colorAt(after, x, y);
      if (apart(color, QUARTERS[index]!) > tolerance) wrong.push(`corner ${index + 1} is ${color}`);
    }
  }
  return wrong;
};

export const wrongDots = (...[before, after, page, places, options]: Parameters<typeof wrongInside>) => [
  ...wrongAround(before, after, page, places),
  ...wrongInside(before, after, page, places, options),
];
