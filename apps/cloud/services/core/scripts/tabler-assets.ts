import { createHash } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const COMPLETE_FONT = "./tabler-icons-complete.woff2";

/**
 * Serves the @k2b/ui icon preset from Core: every WOFF2 file it references, one per font face, under a content
 * version. Each file holds the icons of one unicode-range face, so a page loads only the files whose icons it shows.
 */
export async function buildTablerIconAssets(publicDir: string): Promise<void> {
  const sourceCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const css = await publishTablerFonts(publicDir, await readFile(fileURLToPath(sourceCssUrl), "utf8"));
  await writeFile(resolve(publicDir, "tabler-icons.css"), `${css}\n`);
  // Styles cached before the content versions name this address alone.
  await cp(fileURLToPath(new URL(COMPLETE_FONT, sourceCssUrl)), resolve(publicDir, "tabler-icons.woff2"));
}

/**
 * The icon sheet and the HTML kit reference the same immutable fonts in Core.
 *
 * A page that stays open across an update asks for a file of its own version only when it first shows an icon from it,
 * and the new version no longer has that address. The complete font, the second source of every face, therefore keeps
 * its name. It stands beside the parts, because the policy of a Code page allows fonts from that folder only.
 */
export async function publishTablerFonts(publicDir: string, css: string): Promise<string> {
  const sourceCssUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
  const fontAssets = new Set([...css.matchAll(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/g)].map((match) => match[1]!));
  if (fontAssets.size === 0) throw new Error("@k2b/ui Tabler preset does not reference a WOFF2 asset");
  if (!fontAssets.has(COMPLETE_FONT)) throw new Error(`@k2b/ui Tabler preset does not reference ${COMPLETE_FONT}`);
  await mkdir(resolve(publicDir, "fonts"), { recursive: true });

  for (const fontAsset of fontAssets) {
    const font = await readFile(fileURLToPath(new URL(fontAsset, sourceCssUrl)));
    const filename =
      fontAsset === COMPLETE_FONT ? basename(fontAsset) : `tabler-icons-${createHash("sha256").update(font).digest("hex")}.woff2`;
    await writeFile(resolve(publicDir, "fonts", filename), font);
    css = css.replaceAll(`url(${fontAsset})`, `url(/public/fonts/${filename})`);
  }
  return css;
}
