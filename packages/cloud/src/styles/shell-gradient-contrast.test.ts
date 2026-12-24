import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { appIds, packageDir } from "../../../../scripts/workspace";

const read = (path: string) => readFileSync(resolve(import.meta.dir, path), "utf8");
const shell = read("global.css");
const tokens = read("tokens.css");
const ui = read("../../../ui/src/styles/index.css");
type RGB = [number, number, number];
const isHexColor = (value: string): value is `#${string}` => /^#[\da-f]{6}$/i.test(value);
const rgb = (hex: string): RGB => {
  if (!/^#[\da-f]{6}$/i.test(hex)) throw new Error(`Expected a six-digit sRGB color: ${hex}`);
  return [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];
};
const mix = (a: RGB, weight: number, b: RGB): RGB => [
  a[0] * weight + b[0] * (1 - weight),
  a[1] * weight + b[1] * (1 - weight),
  a[2] * weight + b[2] * (1 - weight),
];
const luminance = (color: RGB) =>
  color
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: RGB, b: RGB) => {
  const values = [luminance(a), luminance(b)].sort((a, b) => a - b);
  return (values[1]! + 0.05) / (values[0]! + 0.05);
};
const declarations = (css: string, name: string) =>
  [...css.matchAll(new RegExp(`${name}:\\s*([^;]+);`, "g"))].map((match) => match[1]!.trim());
const token = (css: string, name: string, dark: boolean): string => {
  const values = declarations(css, name);
  const value = values[dark && values.length > 1 ? 1 : 0];
  if (!value) throw new Error(`Missing ${name}`);
  const variable = value.match(/^var\((--[\w-]+)\)$/)?.[1];
  return variable && declarations(css, variable).length ? token(css, variable, dark) : value;
};

// Follow the workspace app set, including newly added apps. Reading declarations
// avoids starting each application's database/services just to inspect its colors.
const appearances = appIds().flatMap((id) => {
  const path = resolve(import.meta.dir, `../../../../${packageDir(id)}/src/config.ts`);
  const source = existsSync(path) ? readFileSync(path, "utf8") : "";
  const appearance = source.match(/\bappearance:\s*\{([\s\S]*?)\}\s*[,}]/)?.[1];
  if (source.includes("appearance:") && !appearance) throw new Error(`Cannot parse ${id} appearance`);
  if (!appearance) return []; // Gateway and the phone app declare no appearance.
  const color = (key: string): `#${string}` | undefined => {
    const value = appearance?.match(new RegExp(`\\b${key}:\\s*"([^"]+)"`))?.[1];
    if (appearance?.includes(`${key}:`) && !value) throw new Error(`Cannot parse ${id}.${key}`);
    if (value === undefined) return undefined;
    // Fail closed if a new declaration needs a different parser.
    if (!isHexColor(value)) throw new Error(`Expected a six-digit sRGB color: ${value}`);
    return value;
  };
  const accent = color("accent");
  if (!accent) throw new Error(`${id} appearance needs an accent`);
  const from = color("from") ?? accent;
  const to = color("to") ?? from;
  const strength = Number(appearance.match(/\bstrength:\s*(\d+)/)?.[1] ?? 20);
  return [{ id, accent, from, to, via: color("via") ?? "#ffffff", strength }];
});
// A third-party app may declare any color at full strength; the shell must stay readable for it too.
const extremes = (["#000000", "#ffffff", "#0000ff", "#ffff00"] as const).map((color) => ({
  id: `extreme ${color}`,
  accent: color,
  from: color,
  to: color,
  via: color,
  strength: 100,
}));
// The phone canvas caps the declared tint where text sits on it (`min(…, 30%)` light, `min(…, 15%)` dark).
const phoneCap = (dark: boolean) => {
  const rule = shell.match(
    dark ? /--cloud-canvas-dark-strength: min\([^,]+, (\d+)%\)/ : /--cloud-canvas-strength: min\([^,]+, (\d+)%\)/,
  )?.[1];
  if (!rule) throw new Error("Cannot read the phone canvas cap");
  return Number(rule) / 100;
};

describe("shell gradient contrast for built-in and extreme app colors", () => {
  for (const appearance of [...appearances, ...extremes]) {
    for (const dark of [false, true]) {
      test(`${appearance.id} ${dark ? "dark" : "light"}: header titles and controls meet WCAG`, () => {
        // The light canvas uses Tailwind zinc-50 (oklch in Tailwind's source);
        // its sRGB canvas is #fafafa. Other colors come from hex declarations.
        const canvasToken = token(tokens, "--ui-canvas", dark);
        const canvas = rgb(canvasToken === "var(--color-zinc-50)" ? "#fafafa" : canvasToken);
        const from = rgb(appearance.from);
        const to = rgb(appearance.to);
        const secondary = rgb(token(ui, "--k2b-text-secondary", dark));
        const text = rgb(token(ui, "--k2b-text", dark));
        // The phone canvas behind the title row: the app's own gradient, capped.
        const strength = Math.min(dark ? Math.round(appearance.strength / 2) / 100 : appearance.strength / 100, phoneCap(dark));
        const phoneStops = [
          mix(from, strength, canvas),
          dark ? canvas : mix(rgb(appearance.via), strength, canvas),
          mix(to, strength, canvas),
        ];
        const ratios = phoneStops.flatMap((stop, index) => [
          { kind: `header title at phone stop ${index}`, ratio: contrast(text, stop), minimum: 4.5 },
          { kind: `header control at phone stop ${index}`, ratio: contrast(secondary, stop), minimum: 4.5 },
        ]);
        expect(
          ratios.filter(({ ratio, minimum }) => !Number.isFinite(ratio) || ratio < minimum),
          `${appearance.id} ${dark ? "dark" : "light"}`,
        ).toEqual([]);
      });
    }
  }
});
