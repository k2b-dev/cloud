/// <reference path="./woff2.d.ts" />
import anton from "@fontsource/anton/files/anton-latin-400-normal.woff2" with { type: "file" };
import caveat from "@fontsource/caveat/files/caveat-latin-400-normal.woff2" with { type: "file" };
import geistMono from "@fontsource/geist-mono/files/geist-mono-latin-400-normal.woff2" with { type: "file" };
import lora from "@fontsource/lora/files/lora-latin-400-normal.woff2" with { type: "file" };
import onest from "@fontsource/onest/files/onest-latin-400-normal.woff2" with { type: "file" };
import permanentMarker from "@fontsource/permanent-marker/files/permanent-marker-latin-400-normal.woff2" with { type: "file" };
import { LumaError } from "./error";
import type { EditState, TextFont } from "./state";

/** The file of each font. Its name in the page is an own one, so that a font of the same name on the device never takes its place. */
export const fontFiles: Record<TextFont, { family: string; file: string }> = {
  plain: { family: "Luma Plain", file: onest },
  serif: { family: "Luma Serif", file: lora },
  mono: { family: "Luma Mono", file: geistMono },
  handwriting: { family: "Luma Handwriting", file: caveat },
  marker: { family: "Luma Marker", file: permanentMarker },
  headline: { family: "Luma Headline", file: anton },
};
/** The font as CSS and a canvas name it. Letters that its file lacks, such as Greek ones, come from the device. */
export const fontFamily = (font: TextFont): string => `"${fontFiles[font].family}", sans-serif`;

/** Makes a canvas write and measure in this font, with letters as wide as they are and not moved to whole pixels. */
export const setFont = (context: CanvasRenderingContext2D, size: number, font: TextFont): void => {
  context.font = `${size}px ${fontFamily(font)}`;
  context.textRendering = "geometricPrecision";
};

const ready = new Set<TextFont>();
const underway = new Map<TextFont, Promise<void>>();
const load = async (font: TextFont) => {
  const { family, file } = fontFiles[font];
  // A new one for each try, because a font that failed once stays failed.
  const face = new FontFace(family, `url("${new URL(file, import.meta.url).href}")`);
  try {
    await face.load();
  } catch (cause) {
    throw new LumaError("font-missing", { cause });
  }
  document.fonts.add(face);
  ready.add(font);
};

/** Whether text in this font can be measured and drawn. */
export const isFontReady = (font: TextFont): boolean => ready.has(font);
/** Loads a font, once for the whole page. It fails with `font-missing`, and the next call tries again. */
export const loadFont = async (font: TextFont): Promise<void> => {
  if (ready.has(font)) return;
  const work = underway.get(font) ?? load(font).finally(() => underway.delete(font));
  underway.set(font, work);
  await work;
};
/** The fonts of all text that a state shows. */
const fontsOf = ({ marks }: EditState) => new Set(marks.flatMap((mark) => (mark.tool === "text" && !mark.hidden ? [mark.font] : [])));
/** Loads every font that a state needs before it can be drawn. */
export const loadFonts = async (state: EditState): Promise<void> => {
  await Promise.all([...fontsOf(state)].map(loadFont));
};
/** Fails with `font-missing` rather than letting the browser draw the text in another font. */
export const checkFonts = (state: EditState): void => {
  if (![...fontsOf(state)].every(isFontReady)) throw new LumaError("font-missing");
};
