import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { codeRanges, emptyFont } from "./empty-font";

const WEBFONT = "@tabler/icons-webfont/dist/tabler-icons-outline.min.css";
const EMPTY_FONT = "data:font/ttf;base64,";
/** Every icon in one file. Its name is the same in every version, so an address with this name lasts. */
const COMPLETE_FONT = "tabler-icons-complete.woff2";

/**
 * Tabler's outline icons under the family name `tabler-icons`, which applications name in their own styles. Newer
 * versions of Tabler put the filled icons into that family too, and give the outline icons a stylesheet and a family
 * of their own.
 */
export const outlineFamily = (css: string): string => css.replaceAll('"tabler-icons-outline"', '"tabler-icons"');

/**
 * Keeps the WOFF2 source of every `tabler-icons` font face and drops the others. Tabler 3.48 lists WOFF2, WOFF, and
 * TrueType in one face; from 3.50 the font is split into unicode-range faces with one WOFF2 source each. Faces of
 * other families pass through unchanged. Fails when the stylesheet has no Tabler face, or a face has no WOFF2 file.
 *
 * An element takes its line metrics from the first face whose range covers the space. Without one, an icon would sit
 * on the fallback font's baseline, about a tenth of an em off its box. Tabler 3.50 has no such face, so the first face
 * also covers the space here; newer versions bring it.
 */
export function woff2Sources(css: string): { css: string; fonts: string[] } {
  const fonts: string[] = [];
  const reduced = css.replace(/@font-face\s*\{[^}]*\}/g, (face) => {
    if (!/font-family:\s*(["']?)tabler-icons\1\s*[;}]/.test(face)) return face;
    const src = /src:([^;}]*)/.exec(face);
    const sources = [...(src?.[1] ?? "").matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)\s*format\(\s*(["']?)([\w-]+)\3\s*\)/g)];
    const woff2 = sources.find((source) => source[4] === "woff2")?.[2];
    if (!src || !woff2 || woff2.startsWith("data:")) {
      throw new Error(`@k2b/ui found a Tabler font face without a WOFF2 file: ${face.slice(0, 200)}`);
    }
    const reducedFace = face.replace(src[0], `src:url(${woff2})format("woff2")`);
    fonts.push(woff2);
    return fonts.length === 1 ? reducedFace.replace(/unicode-range:\s*(?!U\+20,)/, "unicode-range:U+20,") : reducedFace;
  });
  if (fonts.length === 0) throw new Error("@k2b/ui found no Tabler font face to reduce to WOFF2");
  return { css: reduced, fonts };
}

/**
 * A face without ink for every icon that `css` names. Many icons have the code point of a real character, such as a
 * Chinese or an Arabic letter. While the part for such an icon is on its way, a browser looks further and draws the
 * letter from a font of the system. With this face it finds an empty place, one em wide like the icon. The face stands
 * in the stylesheet itself, so it is there before the first icon, and before the parts, which take precedence over it.
 */
export function emptyIconFace(css: string): string {
  const ranges = codeRanges([...css.matchAll(/content:\s*"\\([0-9a-f]+)"/g)].map((match) => Number.parseInt(match[1]!, 16)));
  if (!ranges.length) throw new Error("@k2b/ui found no icon in the Tabler stylesheet");
  const hex = (point: number) => point.toString(16);
  const covered = ranges.map(([first, last]) => `U+${hex(first)}${last > first ? `-${hex(last)}` : ""}`).join(",");
  return `@font-face{font-family:"tabler-icons";font-style:normal;font-weight:400;src:url(${EMPTY_FONT}${emptyFont(ranges).toString("base64")})format("truetype");unicode-range:${covered}}`;
}

/**
 * Writes `tabler.css` and one content-named WOFF2 file per Tabler font face to `outdir`. Bun would inline small font
 * files as data URLs, which turns the split fonts of Tabler 3.50 into a megabyte of blocking CSS, so the fonts are
 * copied here and reach the bundler only as external files. `webfont` is the Tabler stylesheet that the preset's
 * `@import` names.
 *
 * A page asks for a part when it first shows an icon from it. If the page stayed open while its site was updated, the
 * part of its version may be gone by then. So every face names the complete font as its second source, which a browser
 * asks for only when the part is missing.
 */
export async function buildTablerPreset(outdir: string, webfont = Bun.resolveSync(WEBFONT, import.meta.dir)): Promise<void> {
  const source = await readFile(resolve(import.meta.dir, "../src/icons/tabler.css"), "utf8");
  const importRule = `@import "${WEBFONT}";`;
  if (!source.startsWith(importRule)) throw new Error(`@k2b/ui icon preset must start with ${importRule}`);
  const reduced = woff2Sources(outlineFamily(await readFile(webfont, "utf8")));
  let css = reduced.css;
  for (const font of new Set(reduced.fonts)) {
    const path = font.replace(/[?#].*$/, "");
    const bytes = await readFile(resolve(dirname(webfont), path));
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const filename = `${basename(path, ".woff2").replaceAll(".", "-")}-${hash}.woff2`;
    await writeFile(resolve(outdir, filename), bytes);
    css = css.replaceAll(`url(${font})format("woff2")`, `url(./${filename})format("woff2"),url(./${COMPLETE_FONT})format("woff2")`);
  }
  await copyFile(resolve(dirname(webfont), `fonts/${basename(webfont, ".min.css")}.woff2`), resolve(outdir, COMPLETE_FONT));

  const work = await mkdtemp(join(tmpdir(), "k2b-ui-tabler-"));
  try {
    const entry = join(work, "tabler.css");
    await writeFile(entry, `${emptyIconFace(css)}\n${css}\n${source.slice(importRule.length)}`);
    const result = await Bun.build({ entrypoints: [entry], external: ["*.woff2"], minify: true });
    if (!result.success) throw new AggregateError(result.logs, "@k2b/ui tabler stylesheet build failed");
    const preset = await result.outputs[0]!.text();
    if (preset.replace(EMPTY_FONT, "").includes("data:font/")) throw new Error("@k2b/ui icon preset must not inline an icon font");
    // The minified glyph names are UTF-8 characters. A page without a declared encoding would read them as Latin-1,
    // which no unicode-range face covers, so the split font would never load; the preset declares its encoding.
    await writeFile(resolve(outdir, "tabler.css"), `@charset "UTF-8";\n${preset}`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
