import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

/**
 * The icon font as people get it, for the pages of browser tests. Tabler divides the font into about fifty files, and a
 * browser loads those whose characters a page shows. A test that serves one of them, or the undivided font of the npm
 * package, sees icons that no person sees, and requests that fail for no reason of the product (#7391).
 */
const dist = resolve(import.meta.dir, "../dist");
const fontAddress = /url\((["']?)\.\/([^"')]+\.woff2)\1\)/g;
const preset = () => readFileSync(resolve(dist, "tabler.css"), "utf8");

/**
 * The icon stylesheet with every font file below `base`. Answer an address below it with `iconFontFile`; a page
 * without an address of its own needs a complete `base`, such as `https://harness.test/icon-font/`.
 */
export const iconSheet = (base = "/icon-font/"): string => preset().replace(fontAddress, (_, _quote, file) => `url(${base}${file})`);

/** The file on disk for an address of `iconSheet`. */
export const iconFontFile = (pathname: string): string => resolve(dist, basename(pathname));

/**
 * The icon stylesheet with every font file in it, for a page that no server answers. It leaves out the complete font,
 * the second source of every part, because a part inside the stylesheet is never missing.
 */
export const inlineIconSheet = (): string =>
  preset()
    .replace(/,url\(\.\/tabler-icons-complete\.woff2\)format\(woff2\)/g, "")
    .replace(fontAddress, (_, _quote, file) => `url(data:font/woff2;base64,${readFileSync(iconFontFile(file)).toString("base64")})`);
