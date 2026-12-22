/** Shapes and bounds shared by `PdfViewer`, its loader, and the pdf.js engine. */

/** Only these assets, emitted by the host alongside the engine, can be loaded on behalf of a document. */
export type PdfAssets = { worker: string; openjpeg: string; jbig2: string };

/** A page's size in PDF points at scale 1. */
export type PdfPageSize = { width: number; height: number };

/** One drawn page: an object URL the caller revokes, and its size in pixels. */
export type PdfPageImage = { url: string; width: number; height: number };

export type PdfDocumentHandle = {
  pages: readonly PdfPageSize[];
  /** Draws one page `widthPx` wide; `null` after an abort. The caller revokes the returned URL. */
  draw: (index: number, widthPx: number, signal: AbortSignal, intent?: "display" | "print") => Promise<PdfPageImage | null>;
  /**
   * Lays the selectable, searchable text of one page into `container`. Positions are relative to the page; the font
   * follows `--total-scale-factor` (CSS pixels per point) on the container or above, so zoom changes only that value.
   */
  textLayer: (index: number, container: HTMLElement, signal: AbortSignal) => Promise<void>;
  close: () => Promise<void>;
};

/**
 * Bounds for one document. Bytes and pages bound parsing work and memory; a larger document falls back to the
 * browser's own viewer. Canvas pixels stay below the size Safari still draws (larger canvases come out blank).
 */
export const PDF_LIMITS = {
  maxBytes: 100 * 1024 * 1024,
  maxPages: 2000,
  // An A4 or US Letter scan at 600 dpi needs about 35 MP before downsampling. Bound that input separately.
  maxSourcePixels: 36_000_000,
  maxCanvasPixels: 16_000_000,
  maxImageWidth: 4096,
} as const;

/** The name of the error a document past `PDF_LIMITS` raises; the host shows the browser's viewer instead. */
export const PDF_TOO_LARGE = "PdfTooLargeError";

export const pdfTooLarge = (message: string): Error => Object.assign(new Error(message), { name: PDF_TOO_LARGE });

/**
 * Pixel width for a page image shown `displayWidth` CSS pixels wide: display width times the device pixel ratio
 * (at most 2), at least 400 px where the page allows it, at most `PDF_LIMITS.maxImageWidth`, and always small enough
 * that the canvas stays under `PDF_LIMITS.maxCanvasPixels` for the page's height-to-width `ratio`, also for a very
 * tall page. Very deep zoom turns slightly soft, never blank.
 */
export const pageImageWidth = (displayWidth: number, pixelRatio: number, ratio: number): number => {
  const width = Math.max(
    1,
    Math.floor(
      Math.min(
        Math.max(400, displayWidth * Math.min(Math.max(pixelRatio, 1), 2)),
        PDF_LIMITS.maxImageWidth,
        Math.sqrt(PDF_LIMITS.maxCanvasPixels / Math.max(ratio, 0.1)),
      ),
    ),
  );
  // Canvas dimensions are integers. Rounding just the height up can cross the limit at deep zoom.
  return width * Math.round(width * ratio) > PDF_LIMITS.maxCanvasPixels ? Math.max(1, width - 1) : width;
};

/** CSS pixels per PDF point at 100 %: 96 dpi on screen, 72 points per inch. */
export const PDF_POINT = 96 / 72;

/**
 * The page width most pages share, at a tie the first page's. "Width" fits every page to the area, so a landscape page
 * among portrait ones never scrolls sideways; percentages and fixed zoom follow this common width.
 */
export const commonPageWidth = (pages: readonly PdfPageSize[]): number => {
  const counts = new Map<number, number>();
  for (const page of pages) counts.set(Math.round(page.width), (counts.get(Math.round(page.width)) ?? 0) + 1);
  let best = Math.round(pages[0]?.width ?? 1);
  let most = 0;
  for (const [width, count] of counts)
    if (count > most) {
      best = width;
      most = count;
    }
  return Math.max(1, best);
};
