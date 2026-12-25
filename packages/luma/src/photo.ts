import { LumaError } from "./error";
import { findPicture } from "./file";
import type { Size } from "./geometry";
import { canvasContext, releaseCanvas, render, type Source } from "./render";
import type { EditState } from "./state";

/** An opened photo. It holds one small copy for the preview; the full picture is only read again for saving. */
export type Photo = Size & {
  file: Blob;
  /** Format of the file according to its content, such as `image/jpeg`. */
  type: string;
  /** The copy for the preview. */
  preview: Source & { image: HTMLCanvasElement };
  /** Gives the memory of the preview back. */
  close: () => void;
};

/** About three million pixels: 2048 × 1536, or longer and lower for a panorama. */
export const previewPixels = 2048 * 1536;
/** No browser draws on a canvas with a longer edge reliably. */
const longestCanvas = 16_384;
/** Above this, a complete picture that the browser refuses is too large rather than broken. */
const manyPixels = 100_000_000;

/**
 * Whether this browser opens pictures of this type. `<picture>` answers it: the browser takes a source only if it knows
 * the type. Nothing is requested, because the address is a `data:` one.
 */
const opensType = async (type: string): Promise<boolean> => {
  const picture = document.createElement("picture");
  const source = document.createElement("source");
  const image = document.createElement("img");
  source.type = type;
  source.srcset = "data:,known";
  picture.append(source, image);
  // The browser may choose a moment later.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return image.currentSrc !== "";
};

/** The full picture, turned as the camera held it and in sRGB as soon as it is drawn. The caller must close it. */
export const decode = async (file: Blob, signal?: AbortSignal): Promise<ImageBitmap> => {
  const bitmap = await createImageBitmap(file);
  if (signal?.aborted) {
    bitmap.close();
    signal.throwIfAborted();
  }
  return bitmap;
};

const isBlank = (context: CanvasRenderingContext2D, { width, height }: Size): boolean => {
  const { data } = context.getImageData(0, 0, width, height);
  for (let index = 3; index < data.length; index += 4) if (data[index] !== 0) return false;
  return true;
};

/** Reads a photo. It fails with a `LumaError`, or with the reason of the signal. */
export const openPhoto = async (file: Blob, signal?: AbortSignal): Promise<Photo> => {
  signal?.throwIfAborted();
  const bytes = await file.arrayBuffer().catch((cause: unknown) => {
    throw new LumaError("unreadable", { cause });
  });
  signal?.throwIfAborted();
  const found = findPicture(new Uint8Array(bytes));
  if (!found) throw new LumaError("not-a-picture");
  if (!found.complete) throw new LumaError("damaged");
  const refused = async (cause?: unknown) => {
    const code = (found.pixels ?? 0) > manyPixels ? "too-large" : (await opensType(found.type)) ? "damaged" : "unsupported";
    signal?.throwIfAborted();
    return new LumaError(code, { cause });
  };

  const bitmap = await decode(file, signal).catch(async (cause: unknown) => {
    throw await refused(cause);
  });
  const canvas = document.createElement("canvas");
  try {
    const { width, height } = bitmap;
    const factor = Math.min(1, Math.sqrt(previewPixels / (width * height)), longestCanvas / Math.max(width, height));
    const size = { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
    const context = canvasContext(canvas, size);
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    // WebKit hands over an empty picture for a file that it cannot decode.
    if (isBlank(context, size)) throw await refused();
    const preview: Photo["preview"] = { image: canvas, width, height, placed: { key: "" } };
    const close = () => {
      releaseCanvas(canvas);
      preview.placed = undefined;
    };
    return { file, type: found.type, width, height, preview, close };
  } catch (error) {
    releaseCanvas(canvas);
    throw error;
  } finally {
    bitmap.close();
  }
};

export type PreviewOptions = {
  /** Long edge in pixels, for example of the place on the screen. */
  maxEdge?: number;
  /** The format that will be saved. For JPEG the preview fills what is transparent, as saving does. */
  format?: string;
};

/** JPEG has no transparency; without a background it would turn black. */
export const backgroundFor = (format: string | undefined): string | undefined => (format === "image/jpeg" ? "#ffffff" : undefined);

/** Draws the picture of a state onto a canvas in one go, and gives the canvas its size. */
export const drawPreview = (photo: Photo, state: EditState, canvas: HTMLCanvasElement, { maxEdge, format }: PreviewOptions = {}): void => {
  for (const _ of render(photo.preview, state, { canvas, maxEdge, background: backgroundFor(format) }));
};
