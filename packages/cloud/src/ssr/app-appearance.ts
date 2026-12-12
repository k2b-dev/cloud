import type { AppAppearance } from "../contracts/app";
import { appCanvasTone, appColorStyle, appColorSurfaces, appV2Ink, mixHex } from "./app-color";
import { resolveRuntimeRoute } from "./app-navigation";
import type { RuntimeContext } from "./runtime";

type HexColor = `#${string}`;
const isHexColor = (value: string | undefined): value is HexColor => /^#[0-9a-f]{6}$/i.test(value ?? "");
const clampStrength = (value: number | undefined, fallback: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.min(100, value ?? fallback)) : fallback;

/** The canvas an appearance paints (global.css `.cloud-app-canvas`), with the same fallbacks and clamps. */
const resolveAppCanvas = (appearance: AppAppearance, accent: HexColor) => {
  const from = isHexColor(appearance.background?.from) ? appearance.background.from : accent;
  const to = isHexColor(appearance.background?.to) ? appearance.background.to : from;
  const via = isHexColor(appearance.background?.via) ? appearance.background.via : "#ffffff";
  const angle = Number.isFinite(appearance.background?.angle) ? Math.max(0, Math.min(360, appearance.background?.angle ?? 135)) : 135;
  const strength = clampStrength(appearance.background?.strength, 20);
  return { from, via, to, angle, strength, darkStrength: Math.round(strength / 2) };
};

export const appAppearanceStyle = (appearance: AppAppearance | undefined): string | undefined => {
  if (!isHexColor(appearance?.accent)) return undefined;
  const { from, via, to, angle, strength, darkStrength } = resolveAppCanvas(appearance, appearance.accent);
  return `--app-accent:${appearance.accent};${appColorStyle(appearance.accent)};--app-canvas-from:${from};--app-canvas-via:${via};--app-canvas-to:${to};--app-canvas-angle:${angle}deg;--app-canvas-strength:${strength}%;--app-canvas-dark-strength:${darkStrength}%`;
};

/**
 * Colors global.css paints the app bar's grounds with; app-color.test.ts pins them to the tokens. `text` is the ink of
 * the sidebar's hover (`--k2b-text`) and `hover` the narrow bar's `--ui-hover`.
 */
export const appBarTokens = {
  light: { canvas: appColorSurfaces.light.canvas, text: "#09090b", hover: "#eff0ef", hoverShare: 0.9 },
  dark: { canvas: appColorSurfaces.dark.canvas, text: "#fafafa", hover: "#252c35", hoverShare: 1 },
} as const;

/**
 * Every opaque ground the app bar's entries lie on while a page of `appearance` is open: the canvas gradient's three
 * stops and the hover fills of the narrow and wide bars over them. A page without an app color has the neutral canvas.
 */
export const appBarGrounds = (appearance: AppAppearance | undefined) => {
  const canvas = isHexColor(appearance?.accent) ? resolveAppCanvas(appearance, appearance.accent) : undefined;
  const forTheme = (theme: "light" | "dark") => {
    const tokens = appBarTokens[theme];
    const share = canvas ? (theme === "light" ? canvas.strength : canvas.darkStrength) / 100 : 0;
    const stops: HexColor[] = canvas
      ? [
          mixHex(canvas.from, tokens.canvas, share),
          theme === "light" ? mixHex(canvas.via, tokens.canvas, share) : tokens.canvas,
          mixHex(canvas.to, tokens.canvas, share),
        ]
      : [tokens.canvas];
    return [
      ...stops,
      ...stops.map((ground) => mixHex(tokens.hover, ground, tokens.hoverShare)),
      ...stops.map((ground) => mixHex(tokens.text, ground, 0.05)),
    ];
  };
  return { light: forTheme("light"), dark: forTheme("dark") };
};

/** An app's icon color in the app bar, on every ground of `grounds` (see `appBarGrounds`). */
export const appBarIconStyle = (tone: string | undefined, grounds: ReturnType<typeof appBarGrounds>): string | undefined => {
  if (!isHexColor(tone)) return undefined;
  const { light, dark } = appCanvasTone(tone, grounds);
  return `--app-bar-icon-light:${light};--app-bar-icon-dark:${dark}`;
};

/** The v2 app ink of each theme for a `Layout ui="v2"` page; `global.css` picks the theme's one as `--k2-app-ink`. */
export const appV2InkStyle = (accent: string | undefined): string | undefined => {
  if (!isHexColor(accent)) return undefined;
  const { light, dark } = appV2Ink(accent);
  return `--app-v2-ink-light:${light};--app-v2-ink-dark:${dark}`;
};

export const appAccentStyle = (accent: string | undefined): string | undefined =>
  isHexColor(accent) ? `--app-accent:${accent};${appColorStyle(accent)}` : undefined;

/** Resolve the application owning this route. */
export const resolveCurrentApp = (apps: RuntimeContext["apps"], pathname: string) => {
  return resolveRuntimeRoute(apps, pathname)?.app;
};
