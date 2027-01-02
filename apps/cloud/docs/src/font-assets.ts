import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const textFontFiles = [
  "onest-latin-400-normal.woff2",
  "onest-latin-500-normal.woff2",
  "onest-latin-600-normal.woff2",
  "geist-mono-latin-400-normal.woff2",
  "geist-mono-latin-500-normal.woff2",
] as const;

const displayFontFile = "instrument-sans-latin-wght-normal.woff2";

const generated = join(import.meta.dir, process.env.NODE_ENV === "production" ? "assets" : "../assets", "generated");

const preload = (href: string) => `<link rel="preload" href="${href}" as="font" type="font/woff2" crossorigin>`;

// The asset build names each part of the icon font after its content. The core part holds the most common icons and the
// line metrics of every icon; a browser loads the others when a page shows one of their icons.
let iconFontFiles: string[] | undefined;

/** Without it the icons load last, and Chromium can leave them unpainted until the next repaint. */
export const renderIconFontPreload = (assets: string) => {
  iconFontFiles ??= existsSync(generated)
    ? readdirSync(generated).filter((file) => /^tabler-icons-outline-core-.*\.woff2$/.test(file))
    : [];
  return iconFontFiles.map((file) => preload(`${assets}/generated/${file}`)).join("\n    ");
};

export const renderFontPreloads = (assets: string, includeDisplayFont = false) =>
  [...(includeDisplayFont ? [displayFontFile] : []), ...textFontFiles]
    .map((filename) => preload(`${assets}/fonts/${filename}`))
    .concat(renderIconFontPreload(assets))
    .join("\n    ");
