import { PERSON_COLORS, personColor, personTint } from "../surfaces/person-color";
import { BLACK, contrast, hexOf, mix, type Rgb, rgbOf, SURFACE_DARK, SURFACE_LIGHT, WHITE } from "./colors";

/**
 * The same hues for the dark theme: each is the light hue 45 % towards white, one step for all, so the hues keep their
 * order of lightness. A mark in a person's color (a comment bar, a passage, a dot, a presence swatch) keeps 3:1 on
 * the dark surface with it, and soft initials 4.5:1 on their tint (person-color.test.ts checks both).
 */
export const PERSON_COLORS_DARK = [
  "#ec8888",
  "#c78f7d",
  "#9db77b",
  "#7eb994",
  "#76a799",
  "#7ab3c2",
  "#77a4bc",
  "#9aa2ac",
  "#87a9f4",
  "#918dcc",
  "#af89ea",
] as const;

/** A person's color for the dark theme (see `PERSON_COLORS_DARK`). */
export const personColorDark = (name: string): string => PERSON_COLORS_DARK[personTint(name)]!;

/**
 * A person's color for a mark drawn on the page (a comment bar, a dot, a swatch): `light-dark()` of both hues, so the
 * mark keeps 3:1 against the surface in either theme. Use it in CSS only, never where a hex is expected.
 */
export const personMarkColor = (name: string): string => personMarkColorOf(personColor(name));

/**
 * The mark color of a stored person color: a hue of `PERSON_COLORS` becomes `light-dark()` of it and its dark step;
 * any other color stays as it is. For contracts that keep the hex (a comment's author color) and draw it in CSS.
 */
export const personMarkColorOf = (color: string): string => {
  const index = PERSON_COLORS.findIndex((hue) => hue === color.trim().toLowerCase());
  return index < 0 ? color : `light-dark(${PERSON_COLORS[index]}, ${PERSON_COLORS_DARK[index]})`;
};

/**
 * The contrast a mark keeps against the surface: 4.5:1, so it also keeps the 3:1 of a non-text mark on the tinted fills
 * drawn on that surface, such as a calendar event with dots of its further tags.
 */
const MARK_CONTRAST = 4.5;

/** The first step of `color` towards `target` that has `MARK_CONTRAST` against `surface`: the color itself when it has. */
const markStep = (color: Rgb, target: Rgb, surface: Rgb): Rgb => {
  for (let step = 0; step <= 20; step++) {
    const moved = mix(target, step / 20, color);
    if (contrast(moved, surface) >= MARK_CONTRAST) return moved;
  }
  return target;
};

/**
 * The mark color of a stored data color (a tag, a status, a priority, a person): a dot, a marker or a bar drawn in it
 * keeps 3:1 against the surface and the tinted fills on it in either theme. A hue of `PERSON_COLORS` becomes its
 * person pair, as in `personMarkColorOf`; any other hex becomes `light-dark()` of the step of it that keeps 4.5:1 on
 * the light surface and the step that keeps it on the dark one, each the color itself when it already does. Any other
 * color stays as it is. Use it in CSS only, never where a hex is expected; a fill behind text keeps the stored color.
 */
export const markColorOf = (color: string): string => {
  const person = personMarkColorOf(color);
  if (person !== color) return person;
  const rgb = rgbOf(color.trim());
  if (!rgb) return color;
  return `light-dark(${hexOf(markStep(rgb, BLACK, SURFACE_LIGHT))}, ${hexOf(markStep(rgb, WHITE, SURFACE_DARK))})`;
};
