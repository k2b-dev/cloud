const textFontFiles = [
  "onest-latin-400-normal.woff2",
  "onest-latin-500-normal.woff2",
  "onest-latin-600-normal.woff2",
  "geist-mono-latin-400-normal.woff2",
  "geist-mono-latin-500-normal.woff2",
] as const;

const displayFontFile = "instrument-sans-latin-wght-normal.woff2";

export const renderFontPreloads = (assets: string, includeDisplayFont = false) =>
  [...(includeDisplayFont ? [displayFontFile] : []), ...textFontFiles]
    .map((filename) => `<link rel="preload" href="${assets}/fonts/${filename}" as="font" type="font/woff2" crossorigin>`)
    .join("\n    ");
