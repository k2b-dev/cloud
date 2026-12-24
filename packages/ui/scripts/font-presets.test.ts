import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { buildFontPreset, droppedFaces } from "./font-presets";

const presets = [
  {
    preset: "plex",
    families: ["IBM Plex Sans", "IBM Plex Mono"],
    italics: ["IBM Plex Sans", "IBM Plex Mono"],
    fallbacks: [],
    emoji: false,
  },
  // Onest has no italic face; the fallbacks are local faces and bring no file
  {
    preset: "onest",
    families: ["Onest", "Geist Mono"],
    italics: ["Geist Mono"],
    fallbacks: ["Onest Fallback"],
    // the system's colour emoji, limited to the emoji signs (emoji-font.browser.test.ts)
    emoji: true,
  },
] as const;

for (const { preset, families, italics, fallbacks, emoji } of presets)
  test(`the ${preset} preset ships every font source separately and preserves face selection`, async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "font-presets-"));
    try {
      await buildFontPreset(directory, preset);
      const css = await readFile(resolve(directory, `${preset}.css`), "utf8");
      expect(css).not.toContain("data:");
      expect(css).not.toContain("format(woff)");
      const original = await Bun.build({
        entrypoints: [resolve(import.meta.dir, `../src/fonts/${preset}.css`)],
        external: ["*.woff", "*.woff2"],
        minify: true,
      });
      expect(original.success).toBe(true);
      const declarations = (value: string) => value.replace(/src:(?:url\([^)]*\)format\([^)]*\),?)+;/g, "");
      expect(declarations(css)).toBe(declarations((await original.outputs[0]!.text()).replace(droppedFaces, "")));
      expect(css).not.toMatch(/-(?:math|symbols)-/);
      const faces = css.match(/@font-face\{[^}]+\}/g)!;
      const emojiFaces = faces.filter((face) => face.includes("font-family:k2-emoji;"));
      expect(emojiFaces).toHaveLength(emoji ? 1 : 0);
      for (const face of emojiFaces) {
        expect(face).not.toContain("url(");
        expect(face).toContain("unicode-range:");
      }
      const local = faces.filter((face) => face.includes("local(") && !emojiFaces.includes(face));
      for (const face of local) {
        expect(face).not.toContain("url(");
        expect(face).toMatch(/size-adjust:[\d.]+%/);
        expect(fallbacks.some((family) => face.includes(`font-family:${family};`))).toBe(true);
      }
      for (const family of fallbacks) expect(local.some((face) => face.includes(`font-family:${family};`))).toBe(true);
      for (const face of faces.filter((face) => !local.includes(face) && !emojiFaces.includes(face))) {
        expect(face).toContain("font-display:swap");
        expect(face).toContain("unicode-range:");
        const url = face.match(/url\(([^)]+)\)/)![1]!;
        expect(url).toMatch(/-[a-f0-9]{16}\.woff2$/);
        const bytes = await readFile(resolve(directory, url));
        expect(bytes.subarray(0, 4).toString()).toBe("wOF2");
      }
      for (const family of families) expect(css).toContain(`font-family:${family};font-style:normal;font-display:swap;font-weight:600`);
      for (const family of families)
        expect(css.includes(`font-family:${family};font-style:italic;font-display:swap;font-weight:400`)).toBe(
          (italics as readonly string[]).includes(family),
        );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
