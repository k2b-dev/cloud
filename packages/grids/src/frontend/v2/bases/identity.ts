import type { BaseColor } from "../../../v2/bases";

/**
 * A base's colour of the card palette as the tone of its sign: the dark shades the mockup's marks use (Werkstatt's
 * orange is #c2410c).
 */
export const BASE_COLOR_HEX: Record<BaseColor, string> = {
  blue: "#2563eb",
  emerald: "#047857",
  violet: "#7c3aed",
  orange: "#c2410c",
  red: "#dc2626",
  amber: "#b45309",
  zinc: "#52525b",
  cyan: "#0e7490",
  rose: "#e11d48",
};

/** The palette in the picker's order, the same names the server accepts. */
export const BASE_COLORS: readonly BaseColor[] = ["blue", "emerald", "violet", "orange", "red", "amber", "zinc", "cyan", "rose"];

/**
 * The same palette as the text of a chip on a dark page: the light shades above sink into a dark surface (emerald on
 * dark is hardly readable), so a chip takes each colour's light step there, as @k2b/ui's person colours do.
 */
const OPTION_COLOR_DARK: Record<BaseColor, string> = {
  blue: "#60a5fa",
  emerald: "#34d399",
  violet: "#a78bfa",
  orange: "#fb923c",
  red: "#f87171",
  amber: "#fbbf24",
  zinc: "#a1a1aa",
  cyan: "#22d3ee",
  rose: "#fb7185",
};

/** A palette colour as the tint of a chip, light and dark: what a choice of a select field shows in. */
export const optionColor = (color: BaseColor) => `light-dark(${BASE_COLOR_HEX[color]}, ${OPTION_COLOR_DARK[color]})`;

/** A stored colour name as its tone; a name the palette does not have leaves the sign in Grids' own colour. */
export const baseColor = (color: string): string | undefined => {
  const known = BASE_COLORS.find((entry) => entry === color);
  return known ? BASE_COLOR_HEX[known] : undefined;
};
