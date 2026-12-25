export const hexToRgb = (hex: string): [number, number, number] | null => {
  const m = hex.replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!m) return null;
  return [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)];
};

export const rgbToHex = (r: number, g: number, b: number): string =>
  "#" +
  [r, g, b]
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");

export const rgbToHsl = (r: number, g: number, b: number): [number, number, number] => {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, Math.round(l * 100)];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
};

export const hslToRgb = (h: number, s: number, l: number): [number, number, number] => {
  h /= 360;
  s /= 100;
  l /= 100;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [Math.round(hue2rgb(p, q, h + 1 / 3) * 255), Math.round(hue2rgb(p, q, h) * 255), Math.round(hue2rgb(p, q, h - 1 / 3) * 255)];
};

/**
 * The three values of an RGB or HSL field. The whole field has to be one color, as CSS writes it (`rgb(12, 30, 40)`,
 * `hsl(217deg 91% 60%)`) or the three values alone; a number is never looked for inside other text. Commas or spaces
 * stand between the values, and a `;` may close the line. The transparency of `rgb()` and `hsl()` is left out, as the
 * color field leaves it out.
 */
const values = (text: string, name: "rgb" | "hsl") => {
  const color = text.trim().replace(/\s*;$/, "");
  const call = color.match(new RegExp(`^${name}a?\\(([^()]*)\\)$`, "i"))?.[1];
  let body = (call ?? color).trim();
  if (call !== undefined) {
    // `… / 50%`, or a fourth value after three commas
    const alpha = body.match(/\s*\/\s*(?:\d+(?:\.\d+)?|\.\d+)%?$/) ?? body.match(/(?<=^(?:[^,]*,){2}[^,]*),\s*(?:\d+(?:\.\d+)?|\.\d+)%?$/);
    if (alpha) body = body.slice(0, alpha.index);
  }
  const parts = body.split(/\s*,\s*|\s+/).map((part) => part.match(/^(\+?(?:\d+(?:\.\d+)?|\.\d+))(%|deg)?$/i));
  if (parts.length !== 3) return null;
  const [first, second, third] = parts.map((part) => part && { value: Number(part[1]), unit: (part[2] ?? "").toLowerCase() });
  return first && second && third ? ([first, second, third] as const) : null;
};

/** Red, green and blue from 0 to 255, or in percent; decimals are rounded. Nothing for a value outside that range. */
export const parseRgb = (text: string): [number, number, number] | null => {
  const read = values(text, "rgb");
  if (!read?.every(({ value, unit }) => (unit === "" && value <= 255) || (unit === "%" && value <= 100))) return null;
  const [r, g, b] = read.map(({ value, unit }) => Math.round(unit === "%" ? (value * 255) / 100 : value));
  return [r!, g!, b!];
};

/** Hue from 0 to 360, saturation and lightness from 0 to 100, decimals kept. Nothing for a value outside that range. */
export const parseHsl = (text: string): [number, number, number] | null => {
  const read = values(text, "hsl");
  if (!read) return null;
  const [h, s, l] = read;
  const percent = ({ value, unit }: typeof s) => (unit === "" || unit === "%") && value <= 100;
  if (!(h.unit === "" || h.unit === "deg") || h.value > 360 || !percent(s) || !percent(l)) return null;
  return [h.value, s.value, l.value];
};

/** Relative luminance (WCAG 2.x) of an sRGB colour. */
export const luminance = ([r, g, b]: [number, number, number]): number => {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

/** The level normal text reaches at a contrast ratio: AAA from 7, AA from 4.5, else none. */
const level = (ratio: number): "AAA" | "AA" | null => (ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : null);

/** The WCAG contrast ratio between two luminances, and the level normal text reaches. */
export const contrast = (a: number, b: number) => {
  const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return { ratio, grade: level(ratio) };
};

/** A ratio with one decimal, rounded down where rounding up would show a level it does not reach (4.48 is not 4.5). */
export const shownRatio = (ratio: number) => {
  const rounded = Math.round(ratio * 10) / 10;
  return level(rounded) === level(ratio) ? rounded : rounded - 0.1;
};
