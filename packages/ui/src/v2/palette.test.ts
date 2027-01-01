import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BLACK, chipStyle, contrast, mix, rgbOf, SURFACE_DARK, SURFACE_LIGHT, WHITE } from "./colors";
import { dataColor, dataColorOf, dataColors, dataColorTones } from "./palette";

// The named data palette: every colour keeps a chip's words readable on its tint in both themes, and v2.css holds the
// same two steps as palette.ts.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
/** The share of the colour in a tag chip's tint (`.k2-chip[data-kind="tag"]` in v2.css). */
const TINT = 0.12;
/** The share of the colour in the words of a tag of no hex colour, which has no words of its own (`chipStyle`). */
const WORDS = 0.78;

describe("the data palette", () => {
  test("a chip's words keep 4.5:1 on its tint, light and dark, for every colour", () => {
    for (const name of dataColors) {
      // a light tone alone would sink into the dark surface (zinc 3.9:1): the dark block takes the light step
      const light = rgbOf(dataColorTones[name].light)!;
      const dark = rgbOf(dataColorTones[name].dark)!;
      expect(contrast(mix(light, WORDS, BLACK), mix(light, TINT, SURFACE_LIGHT))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(mix(dark, WORDS, WHITE), mix(dark, TINT, SURFACE_DARK))).toBeGreaterThanOrEqual(4.5);
      const words = chipStyle(dataColorTones[name].light)!;
      expect(contrast(rgbOf(words["--k2-c-words"]!)!, mix(light, TINT, SURFACE_LIGHT))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(rgbOf(words["--k2-c-words-dark"]!)!, mix(light, TINT, SURFACE_DARK))).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("the chip mixes its tint and words with the shares this test assumes", () => {
    expect(css).toContain(
      `background: color-mix(in srgb, var(--k2-c, var(--k2-n500)) ${Math.round(TINT * 100)}%, var(--k2-surface));\n  --k2-chip-ink: color-mix(in srgb, var(--k2-c, var(--k2-n500)) ${Math.round(WORDS * 100)}%, var(--k2-ink-mix));`,
    );
  });

  test("v2.css holds each colour's light tone on the page and its light step in the dark block", () => {
    const dark = css.slice(css.indexOf('  .k2-ui[data-theme="dark"] {'));
    for (const name of dataColors) {
      expect(css).toContain(`\n  --k2-data-${name}: ${dataColorTones[name].light};`);
      expect(dark).toContain(`\n    --k2-data-${name}: ${dataColorTones[name].dark};`);
      expect(css).toContain(`.k2-ui .k2-color-preset[data-k2-data="${name}"] {\n  background: ${dataColor(name)};\n}`);
    }
  });

  test("a menu entry's accent words keep 4.5:1 on the menu and on a marked entry, light and dark, for every colour", () => {
    // the entry's colour: the theme's step, this share of it, the rest the ink (`.k2-mi[data-accent]` in v2.css)
    const SHARE = 0.92;
    // the menu (`--k2-surface`) and a marked entry (`--k2-n100`), light and dark
    const light = [SURFACE_LIGHT, rgbOf("#f2f3f5")!];
    const dark = [SURFACE_DARK, rgbOf("#20242a")!];
    expect(css).toContain("\n  --k2-n100: #f2f3f5;");
    expect(css).toContain("\n    --k2-n100: #20242a;");
    for (const name of dataColors) {
      expect(css).toContain(
        `.k2-ui .k2-mi[data-accent="${name}"] {\n  color: color-mix(in srgb, ${dataColor(name)} ${Math.round(SHARE * 100)}%, var(--k2-ink-mix));\n}`,
      );
      const words = mix(rgbOf(dataColorTones[name].light)!, SHARE, BLACK);
      const wordsDark = mix(rgbOf(dataColorTones[name].dark)!, SHARE, WHITE);
      for (const ground of light) expect([name, contrast(words, ground) >= 4.5]).toEqual([name, true]);
      for (const ground of dark) expect([name, contrast(wordsDark, ground) >= 4.5]).toEqual([name, true]);
    }
    // the tone alone would not keep it: rose on a marked entry is 4.3:1
    expect(contrast(rgbOf(dataColorTones.rose.light)!, light[1]!)).toBeLessThan(4.5);
  });

  test("a stored name or its tone's hex is the palette colour; anything else is none", () => {
    expect(dataColorOf("emerald")).toBe("emerald");
    expect(dataColorOf(" Emerald ")).toBe("emerald");
    expect(dataColorOf("#047857")).toBe("emerald");
    // any case, and an opaque alpha is the same colour
    expect(dataColorOf("#7C3AED")).toBe("violet");
    expect(dataColorOf("#7c3aedFF")).toBe("violet");
    // a translucent tone, a dark step (the page picks the step), an own colour: none
    for (const other of [undefined, "", "green", "#7c3aed80", "#a78bfa", "#3b82f6", "#7c3", "var(--k2-data-blue)"])
      expect(dataColorOf(other)).toBeUndefined();
  });
});
