import { LumaError } from "./error";
import { loadFonts } from "./fonts";
import { outputSize, type Size } from "./geometry";
import { backgroundFor, canRead, decode, inTurn, type Photo, safePixels } from "./photo";
import { releaseCanvas, render } from "./render";
import { type EditState, readState } from "./state";

export const saveFormats = ["image/jpeg", "image/png", "image/webp"] as const;
export type SaveFormat = (typeof saveFormats)[number];

export type SaveOptions = {
  /** Without a format, it is that of `ownFormat`. */
  format?: SaveFormat;
  /** 0 to 1, for JPEG and WebP. */
  quality?: number;
  /** Long edge in pixels. Without it, the picture has every pixel that the crop leaves. */
  maxEdge?: number;
  signal?: AbortSignal;
};
export type SavedPhoto = Size & { blob: Blob };

/** WebP cannot store a longer edge. Chromium cuts the rest off without an error. */
const longestWebp = 16_383;

/** An error that offers the next smaller size, if there is one. */
const tooLarge = ({ width, height }: Size, cause?: unknown) => {
  const edge = Math.max(width, height);
  const next = Math.floor(edge * Math.min(Math.SQRT1_2, Math.sqrt(safePixels / (width * height))));
  return new LumaError("too-large", { maxEdge: next >= 1 ? next : undefined, cause });
};

/** Lets the page answer to the person before the next part of the work. */
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const encode = (canvas: HTMLCanvasElement, format: SaveFormat, quality?: number, signal?: AbortSignal) =>
  new Promise<Blob | null>((resolve, reject) => {
    // Nothing can stop an encoder, but nobody has to wait for it.
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    canvas.toBlob(resolve, format, quality);
  });

let supported: Promise<readonly SaveFormat[]> | undefined;
/** The formats that this browser can save. A browser answers with a PNG when it does not know a format, as Safari does for WebP. */
export const supportedFormats = (): Promise<readonly SaveFormat[]> => {
  supported ??= (async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const blobs = await Promise.all(saveFormats.map((format) => encode(canvas, format)));
    releaseCanvas(canvas);
    // No answer at all says nothing about the format, so the next call asks again.
    if (blobs.includes(null)) supported = undefined;
    return saveFormats.filter((format, index) => blobs[index]?.type === format);
  })();
  return supported;
};

/** Whether some pixel has an opacity that fits. It reads the canvas in parts and stops at the first one. */
const hasAlpha = async (canvas: HTMLCanvasElement, fits: (alpha: number) => boolean, signal?: AbortSignal): Promise<boolean> => {
  const { width, height } = canvas;
  const context = canvas.getContext("2d");
  const rows = Math.max(1, Math.floor(2_000_000 / width));
  for (let top = 0; context && top < height; top += rows) {
    const { data } = context.getImageData(0, top, width, Math.min(rows, height - top));
    for (let index = 3; index < data.length; index += 4) if (fits(data[index]!)) return true;
    await pause();
    signal?.throwIfAborted();
  }
  return false;
};
const isVisible = (alpha: number) => alpha > 0;
const isTransparent = (alpha: number) => alpha < 255;

/**
 * The format that a photo gets when nobody chooses one: its own. Where this browser cannot save that, such as AVIF, it is
 * PNG for a photo with transparent parts and JPEG for every other one.
 */
export const ownFormat = async (photo: Photo): Promise<SaveFormat> => {
  const formats = await supportedFormats();
  const own = formats.find((format) => format === photo.type);
  return own ?? ((await hasAlpha(photo.preview.image, isTransparent)) ? "image/png" : "image/jpeg");
};

/**
 * Makes sure that the photo reached the canvas. With too little memory, a browser may hand over an empty photo or ignore
 * the drawing, both without an error. A crop can be empty for a good reason, but an opened photo never is as a whole. So
 * an empty canvas gets the whole photo for a moment, and if that does not show either, the memory was not enough.
 */
const checkPlaced = async (canvas: HTMLCanvasElement, bitmap: ImageBitmap, signal?: AbortSignal) => {
  if (await hasAlpha(canvas, isVisible, signal)) return;
  const { width, height } = canvas;
  const context = canvas.getContext("2d");
  context?.drawImage(bitmap, 0, 0, width, height);
  if (!(await hasAlpha(canvas, isVisible, signal))) throw tooLarge(canvas);
  context?.clearRect(0, 0, width, height);
};

/**
 * Reads the full picture, draws it exactly as the preview and encodes it. The result is a new file with nothing but the
 * pixels: no place, no camera and no date. Its colors are sRGB, and a browser may add its general sRGB profile.
 *
 * The state stays untouched whatever happens. When the memory of the device is not enough, the error is `too-large` and
 * offers a smaller `maxEdge`.
 */
export const savePhoto = async (photo: Photo, input: EditState, options: SaveOptions = {}): Promise<SavedPhoto> => {
  const { quality = 0.9, maxEdge, signal } = options;
  signal?.throwIfAborted();
  const state = readState(input);
  const format = options.format ?? (await ownFormat(photo));
  if (!(await supportedFormats()).includes(format)) throw new LumaError("cannot-encode");
  const size = outputSize(photo, state, maxEdge);
  if (format === "image/webp" && Math.max(size.width, size.height) > longestWebp)
    throw new LumaError("too-large", { maxEdge: longestWebp });
  await loadFonts(state);

  return inTurn(async () => {
    signal?.throwIfAborted();
    const canvas = document.createElement("canvas");
    try {
      const bitmap = await decode(photo.file, signal);
      const work = render({ image: bitmap, width: photo.width, height: photo.height }, state, {
        canvas,
        maxEdge,
        background: backgroundFor(format),
      });
      try {
        work.next();
        await checkPlaced(canvas, bitmap, signal);
      } finally {
        bitmap.close();
      }
      for (const _ of work) {
        await pause();
        signal?.throwIfAborted();
      }
      const blob = await encode(canvas, format, quality, signal);
      if (!blob?.size) throw tooLarge(size);
      if (blob.type !== format) throw new LumaError("cannot-encode");
      return { blob, ...size };
    } catch (cause) {
      signal?.throwIfAborted();
      if (cause instanceof LumaError && cause.code !== "too-large") throw cause;
      // The file opened before. If it cannot even be read now, it is gone; otherwise the memory is not enough.
      if (!(await canRead(photo.file))) throw new LumaError("unreadable", { cause });
      if (cause instanceof LumaError || cause instanceof RangeError || cause instanceof DOMException) throw tooLarge(size, cause);
      throw cause;
    } finally {
      releaseCanvas(canvas);
    }
  });
};
