import { version } from "katex";

export const katexAssetDirectory = `katex-${version}`;
export const katexStylesHref = `/public/notebooks/${katexAssetDirectory}/katex.css`;
/** The faces nearly every formula is set in. A page that opens with one loads them with its stylesheets, so the text beside it stays. */
export const katexFontHrefs = ["KaTeX_Main-Regular", "KaTeX_Math-Italic"].map(
  (face) => `/public/notebooks/${katexAssetDirectory}/fonts/${face}.woff2`,
);
