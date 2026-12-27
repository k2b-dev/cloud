import { markColorOf } from "../../surfaces/mark-color";
import { contrast, hexOf, mix, type Rgb, rgbOf, SURFACE_DARK, SURFACE_LIGHT, WHITE } from "../colors";
import { type DataColor, dataColorTones, isDataColor } from "../palette";
import type { TimeCalendarEvent } from "./types";

/** The shades of one color on a page: its tint, the tint under the pointer, text on either of them, and its dot. */
export type Shades = { readonly fill: string; readonly hover: string; readonly ink: string; readonly dot: string };
export type Tone = { readonly light: Shades; readonly dark: Shades };

const DARK_INK: Rgb = [9, 9, 11];
/** Text keeps the first against the tint and the second against the stronger one under the pointer. */
const reads = (ink: Rgb, fill: Rgb, hover: Rgb): boolean => contrast(ink, fill) >= 7.1 && contrast(ink, hover) >= 6;
/** Closer to the page than this, a color has no visible tint, such as white on a light page. */
const VISIBLE = 1.05;

const shadesOf = (color: Rgb, dot: string, page: Rgb, shares: readonly [number, number], towards: Rgb): Shades => {
  const tints = (part: number) => [mix(color, shares[0] * part, page), mix(color, shares[1] * part, page)] as const;
  let [fill, hover] = tints(1);
  // Under a color as strong as white on a dark page even the strongest text needs a quieter tint.
  for (let part = 9; part > 2 && !reads(towards, fill, hover); part--) [fill, hover] = tints(part / 10);
  let ink = color;
  for (let step = 1; step <= 20 && !reads(ink, fill, hover); step++) ink = mix(towards, step / 20, color);
  return { fill: hexOf(fill), hover: hexOf(hover), ink: hexOf(ink), dot };
};

const lightOf = (color: Rgb, dot: string) => shadesOf(color, dot, SURFACE_LIGHT, [0.14, 0.22], DARK_INK);
const darkOf = (color: Rgb, dot: string) => shadesOf(color, dot, SURFACE_DARK, [0.24, 0.34], WHITE);

/** The shades of the named tones on a light page are set by eye; the others follow the rule for free colors. */
const LIGHT: Partial<Record<DataColor, Shades>> = {
  blue: { fill: "#e6eefd", hover: "#d8e5fc", ink: "#1e3f8f", dot: "#3b74e8" },
  emerald: { fill: "#def4e8", hover: "#cdeddb", ink: "#0b5138", dot: "#13976a" },
  amber: { fill: "#fcf0d3", hover: "#f8e6bb", ink: "#6a3d06", dot: "#c47a08" },
  red: { fill: "#fde8e6", hover: "#fbdad7", ink: "#861a15", dot: "#de4a41" },
  violet: { fill: "#eee9fd", hover: "#e3dbfb", ink: "#4d2a9c", dot: "#8259e6" },
  cyan: { fill: "#daf2f7", hover: "#c7eaf2", ink: "#0e4d60", dot: "#1690ad" },
  zinc: { fill: "#eef0f3", hover: "#e3e6eb", ink: "#363b45", dot: "#7d8491" },
};

const known = new Map<string, Tone>();

const namedTone = (name: DataColor): Tone => {
  const { light, dark } = dataColorTones[name];
  return { light: LIGHT[name] ?? lightOf(rgbOf(light)!, light), dark: darkOf(rgbOf(dark)!, dark) };
};

/** Both sides of a `light-dark()`, because the dark pages of v2 do not set `color-scheme`. */
const dotsOf = (color: string): [light: string, dark: string] => {
  const both = /^light-dark\((#[0-9a-f]+), (#[0-9a-f]+)\)$/i.exec(markColorOf(color));
  return both ? [both[1]!, both[2]!] : [color, color];
};

/** The tone of a name of the palette or a hex color; anything else is blue, the color of an event without one. */
export const toneOf = (color: string | undefined): Tone => {
  const key = color?.trim().toLowerCase() ?? "blue";
  let tone = known.get(key);
  if (tone) return tone;
  const rgb = rgbOf(key);
  if (isDataColor(key)) tone = namedTone(key);
  else if (!rgb) tone = toneOf("blue");
  else {
    const [light, dark] = dotsOf(hexOf(rgb));
    const zinc = toneOf("zinc");
    tone = {
      light: contrast(rgb, SURFACE_LIGHT) < VISIBLE ? zinc.light : lightOf(rgb, light),
      dark: contrast(rgb, SURFACE_DARK) < VISIBLE ? zinc.dark : darkOf(rgb, dark),
    };
  }
  if (known.size > 500) known.clear();
  known.set(key, tone);
  return tone;
};

/** The color of an event: gray while only its time may be seen, else its own color, else its tone. */
export const eventTone = (event: Pick<TimeCalendarEvent, "busy" | "color" | "tone">): Tone =>
  toneOf(event.busy ? "zinc" : event.color !== undefined && rgbOf(event.color.trim()) ? event.color : event.tone);

const styles = new WeakMap<Tone, Record<string, string>>();

/**
 * The tone as custom properties for an element with the class `k2-tcal-tone`, which picks light or dark and offers
 * `--tcal-fill`, `--tcal-hover`, `--tcal-ink` and `--tcal-dot`. The same object for the same tone.
 */
export const toneStyle = (tone: Tone): Record<string, string> => {
  let style = styles.get(tone);
  if (!style) {
    style = {};
    for (const theme of ["light", "dark"] as const) {
      for (const [name, value] of Object.entries(tone[theme])) style[`--tcal-${name}-${theme}`] = value;
    }
    styles.set(tone, style);
  }
  return style;
};
