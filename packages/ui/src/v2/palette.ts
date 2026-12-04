import { useControlMessages } from "./control-messages";

/**
 * The named data palette: the colours an app gives its own things by name, such as a base, a choice of a field or a
 * card (the same nine names as Cloud's resource colours). Each name has its tone on a light page and its light step on
 * a dark one, where the tone would sink into the surface. A chip's words keep 4.5:1 on its tint in both themes
 * (palette.test.ts).
 *
 * In a style, a name is its token, `dataColor(name)` (`var(--k2-data-<name>)`). v2.css holds the two steps and turns
 * to the light one in the same dark scopes as every other token of v2: a `.dark` page, `.dark` or `data-theme="dark"`
 * on the scope, on screen only. A `light-dark()` would follow `color-scheme` instead, which those scopes do not set.
 */
export const dataColors = ["blue", "emerald", "violet", "orange", "red", "amber", "zinc", "cyan", "rose"] as const;

export type DataColor = (typeof dataColors)[number];

/** Each colour's tone on a light page and its light step on a dark one; v2.css holds the same (palette.test.ts). */
export const dataColorTones: Readonly<Record<DataColor, { readonly light: string; readonly dark: string }>> = {
  blue: { light: "#2563eb", dark: "#60a5fa" },
  emerald: { light: "#047857", dark: "#34d399" },
  violet: { light: "#7c3aed", dark: "#a78bfa" },
  orange: { light: "#c2410c", dark: "#fb923c" },
  red: { light: "#dc2626", dark: "#f87171" },
  amber: { light: "#b45309", dark: "#fbbf24" },
  zinc: { light: "#52525b", dark: "#a1a1aa" },
  cyan: { light: "#0e7490", dark: "#22d3ee" },
  rose: { light: "#e11d48", dark: "#fb7185" },
};

export const isDataColor = (value: string): value is DataColor => (dataColors as readonly string[]).includes(value);

/** A palette colour for a style (`Chip color`, `Mark color`, a custom property): its token, light or dark by the page. */
export const dataColor = (name: DataColor) => `var(--k2-data-${name})`;

/**
 * What an app stored, as the palette's name: the name itself, or the hex of its tone (a swatch picks the tone as hex).
 * Anything else, such as an own colour from before, is no palette colour.
 */
export const dataColorOf = (value: string | undefined): DataColor | undefined => {
  if (value === undefined) return undefined;
  const plain = value.trim().toLowerCase();
  if (isDataColor(plain)) return plain;
  return dataColors.find((name) => dataColorTones[name].light === plain);
};

/** The colour names in the inherited locale ("Smaragd", "Emerald"), for a picker, a select or a swatch's name. */
export const useDataColorNames = (): ((name: DataColor) => string) => {
  const t = useControlMessages();
  return (name) => t().dataColor({ color: name });
};
