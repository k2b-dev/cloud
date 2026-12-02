import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Each preset of src/fonts with the Fontsource packages its faces come from. */
export const fontPresets = {
  plex: ["ibm-plex-sans", "ibm-plex-mono"],
  onest: ["onest", "geist-mono"],
} as const;

/** Math and symbols: their ranges hold emoji, so a page with one would load a face that draws no emoji. */
export const droppedFaces = /@font-face\{[^}]*\/onest-(?:math|symbols)-[^}]*\}/g;

/** Keep font binaries out of render-blocking CSS, including in the published presets. */
export async function buildFontPreset(outdir: string, preset: keyof typeof fontPresets): Promise<void> {
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, `../src/fonts/${preset}.css`)],
    external: ["*.woff", "*.woff2"],
    minify: true,
  });
  if (!result.success) throw new AggregateError(result.logs, `${preset} stylesheet build failed`);
  let css = (await result.outputs[0]!.text()).replace(/,url\([^)]+\.woff\)format\(woff\)/g, "").replace(droppedFaces, "");
  const assets = new Set([...css.matchAll(/url\(\.\/files\/([^()]+\.woff2)\)/g)].map((match) => match[1]!));
  if (!assets.size || css.includes("data:") || /\.woff\)/.test(css)) throw new Error(`Unexpected ${preset} font sources`);
  await mkdir(resolve(outdir, "fonts"), { recursive: true });
  for (const asset of assets) {
    const family = fontPresets[preset].find((name) => asset.startsWith(`${name}-`));
    if (!family) throw new Error(`${asset} belongs to no family of the ${preset} preset`);
    const source = dirname(Bun.resolveSync(`@fontsource/${family}/400.css`, import.meta.dir));
    const bytes = await readFile(resolve(source, "files", asset));
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const filename = asset.replace(".woff2", `-${hash}.woff2`);
    await writeFile(resolve(outdir, "fonts", filename), bytes);
    css = css.replaceAll(`./files/${asset}`, `./fonts/${filename}`);
  }
  await writeFile(resolve(outdir, `${preset}.css`), css);
}
