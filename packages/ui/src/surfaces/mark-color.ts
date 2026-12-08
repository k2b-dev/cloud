import { BLACK, contrast, hexOf, mix, type Rgb, rgbOf, SURFACE_DARK, SURFACE_LIGHT, WHITE } from "../v2/colors";
import { personMarkColorOf } from "./person-color";

/** The first step of `color` towards `target` that has 3:1 against `surface`: the color itself when it already has. */
const markStep = (color: Rgb, target: Rgb, surface: Rgb): Rgb => {
  for (let step = 0; step <= 20; step++) {
    const moved = mix(target, step / 20, color);
    if (contrast(moved, surface) >= 3) return moved;
  }
  return target;
};

/**
 * The mark color of a stored data color (a tag, a status, a priority, a person): a dot, a marker or a bar drawn in it
 * keeps 3:1 against the surface in either theme. A hue of `PERSON_COLORS` becomes its person pair, as in
 * `personMarkColorOf`; any other hex becomes `light-dark()` of the step of it that keeps 3:1 on the light surface and
 * the step that keeps it on the dark one, each the color itself when it already does. Any other color stays as it
 * is. Use it in CSS only, never where a hex is expected; a fill behind text keeps the stored color.
 */
export const markColorOf = (color: string): string => {
  const person = personMarkColorOf(color);
  if (person !== color) return person;
  const rgb = rgbOf(color.trim());
  if (!rgb) return color;
  const light = hexOf(markStep(rgb, BLACK, SURFACE_LIGHT));
  const dark = hexOf(markStep(rgb, WHITE, SURFACE_DARK));
  return light === hexOf(rgb) && dark === light ? color : `light-dark(${light}, ${dark})`;
};
