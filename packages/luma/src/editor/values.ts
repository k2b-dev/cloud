import type { Adjustments, Look } from "../state";
import type { EditorMessages } from "./messages";

/** A slider counts from -100 to 100 around "no change", or from 0 to 100; the package counts in shares. */
type Scale = { min: number; toSlider: (value: number) => number; toState: (value: number) => number };
const around = (neutral: 0 | 1): Scale => ({
  min: -100,
  toSlider: (value) => Math.round((value - neutral) * 100),
  toState: (value) => neutral + value / 100,
});
const from0: Scale = { min: 0, toSlider: (value) => Math.round(value * 100), toState: (value) => value / 100 };

export const strengthScale = from0;
export const scales: Record<keyof Adjustments, Scale> = {
  brightness: around(1),
  contrast: around(1),
  saturation: around(1),
  warmth: around(0),
  vignette: from0,
  grain: from0,
};
export const numberFormat = (scale: Scale): Intl.NumberFormatOptions =>
  scale.min < 0 ? { signDisplay: "exceptZero" } : { style: "decimal" };

export const groups = [
  { title: "light", keys: ["brightness", "contrast"] },
  { title: "color", keys: ["saturation", "warmth"] },
  { title: "effect", keys: ["vignette", "grain"] },
] as const satisfies readonly { title: keyof EditorMessages; keys: readonly (keyof Adjustments)[] }[];

const lookTexts = {
  original: "lookNatural",
  vivid: "lookVivid",
  soft: "lookSoft",
  mono: "lookMono",
  warm: "lookWarm",
  cool: "lookCool",
  "mono-hard": "lookMonoHard",
  faded: "lookFaded",
  vintage: "lookVintage",
} as const satisfies Record<Look, keyof EditorMessages>;

/** `parted` keeps the soft hyphen, where a long name takes a second line. Everywhere else nobody should find one in the name. */
export const lookName = (t: EditorMessages, look: Look, parted = false): string =>
  parted ? t[lookTexts[look]] : t[lookTexts[look]].replaceAll("\u00ad", "");

const formatNames: Record<string, string> = {
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WebP",
  "image/avif": "AVIF",
  "image/gif": "GIF",
  "image/heic": "HEIC",
  "image/heif": "HEIF",
  "image/bmp": "BMP",
  "image/svg+xml": "SVG",
};
export const formatName = (type: string): string => formatNames[type] ?? type.replace(/^image\//, "").toUpperCase();
