import { LumaError } from "./error";
import { findPicture } from "./file";
import { type Area, outputSize, type Size, visibleArea } from "./geometry";
import { canvasContext, density, type Placed, releaseCanvas, render, type Source } from "./render";
import { type EditState, readState } from "./state";

type Copy = Source & { image: HTMLCanvasElement };

/**
 * An opened photo. It holds one small copy for the preview, and a second one of a small part after `sharpenPreview`. The
 * full picture is only read again for that part and for saving.
 */
export type Photo = Size & {
  file: Blob;
  /** Format of the file according to its content, such as `image/jpeg`. */
  type: string;
  /** The copy of the whole photo for the preview. */
  preview: Copy;
  /** A copy of the part that a crop shows, with more of its pixels. */
  part?: Copy;
  /** What each canvas keeps for its next drawing. */
  placed: WeakMap<HTMLCanvasElement, Placed>;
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

const hasPixels = ({ data }: ImageData): boolean => {
  for (let index = 3; index < data.length; index += 4) if (data[index] !== 0) return true;
  return false;
};
const isBlank = (context: CanvasRenderingContext2D, { width, height }: Size) => !hasPixels(context.getImageData(0, 0, width, height));

/** Whether the browser still reaches the file. */
export const canRead = (file: Blob): Promise<boolean> =>
  file
    .slice(0, 1)
    .arrayBuffer()
    .then(
      () => true,
      () => false,
    );

/** How many pixels a copy of this part has for each pixel of the photo. */
const copyDensity = ({ width, height }: Size) =>
  Math.min(1, Math.sqrt(previewPixels / (width * height)), longestCanvas / Math.max(width, height));

const drawCopy = (canvas: HTMLCanvasElement, bitmap: ImageBitmap, area: Area): CanvasRenderingContext2D => {
  const factor = copyDensity(area);
  const width = Math.max(1, Math.round(area.width * factor));
  const height = Math.max(1, Math.round(area.height * factor));
  const context = canvasContext(canvas, { width, height });
  context.drawImage(bitmap, area.x, area.y, area.width, area.height, 0, 0, width, height);
  return context;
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
    const context = drawCopy(canvas, bitmap, { x: 0, y: 0, width, height });
    // WebKit hands over an empty picture for a file that it cannot decode.
    if (isBlank(context, canvas)) throw await refused();
    const photo: Photo = {
      file,
      type: found.type,
      width,
      height,
      preview: { image: canvas, width, height },
      placed: new WeakMap(),
      close: () => {
        releaseCanvas(canvas);
        if (photo.part) releaseCanvas(photo.part.image);
        photo.part = undefined;
        photo.placed = new WeakMap();
      },
    };
    return photo;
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

/** The copy with the most pixels that holds everything a crop shows. */
const copyFor = (photo: Photo, area: Area): Copy => {
  const { part, preview } = photo;
  const holds =
    part?.area &&
    part.area.x <= area.x &&
    part.area.y <= area.y &&
    part.area.x + part.area.width >= area.x + area.width &&
    part.area.y + part.area.height >= area.y + area.height;
  return holds && density(part) > density(preview) ? part : preview;
};

/** Draws the picture of a state onto a canvas in one go, and gives the canvas its size. */
export const drawPreview = (photo: Photo, input: EditState, canvas: HTMLCanvasElement, { maxEdge, format }: PreviewOptions = {}): void => {
  const state = readState(input);
  const placed = photo.placed.get(canvas) ?? {};
  photo.placed.set(canvas, placed);
  const source = copyFor(photo, visibleArea(photo, state));
  for (const _ of render(source, state, { canvas, maxEdge, background: backgroundFor(format), placed }));
};

/** The part that a preview still lacks, by photo. Only the newest wish counts, also for a reading that is on its way. */
const wishes = new WeakMap<Photo, Area | undefined>();
const readings = new WeakMap<Photo, Promise<boolean>>();
/** Resolves when no reading for the preview holds the full picture any more, so that it is never in the memory twice. */
export const previewRead = async (photo: Photo): Promise<void> => {
  await readings.get(photo)?.catch(() => undefined);
};

/**
 * Reads the full picture beside the page. WebKit holds the page while it reads a photo, for more than a second with 48
 * megapixels, and here the person goes on with the next slider. Where a worker is not allowed or fails, the page reads.
 */
const decodeAside = async (file: Blob): Promise<ImageBitmap> => {
  const script =
    "onmessage = ({ data }) => createImageBitmap(data).then((bitmap) => postMessage(bitmap, [bitmap]), () => postMessage(null));";
  const address = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
  let worker: Worker | undefined;
  try {
    const bitmap = await new Promise<ImageBitmap | null>((resolve) => {
      worker = new Worker(address);
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = () => resolve(null);
      worker.postMessage(file);
    }).catch(() => null);
    return bitmap ?? (await decode(file));
  } finally {
    worker?.terminate();
    URL.revokeObjectURL(address);
  }
};

const readPart = async (photo: Photo): Promise<boolean> => {
  const bitmap = await decodeAside(photo.file).catch(async (cause: unknown) => {
    throw new LumaError((await canRead(photo.file)) ? "too-large" : "unreadable", { cause });
  });
  const canvas = document.createElement("canvas");
  try {
    const area = wishes.get(photo);
    // The person went back to a wider crop or closed the photo in the meantime.
    if (!area || photo.preview.image.width === 0) return false;
    const context = drawCopy(canvas, bitmap, area);
    if (isBlank(context, canvas)) {
      // Either this part is transparent, or the browser had too little memory and handed over an empty picture.
      const { image } = photo.preview;
      const factor = density(photo.preview);
      const [x, y] = [Math.floor(area.x * factor), Math.floor(area.y * factor)];
      const size = { width: Math.ceil(area.width * factor), height: Math.ceil(area.height * factor) };
      const shown = image.getContext("2d")?.getImageData(x, y, size.width, size.height);
      if (shown && hasPixels(shown)) throw new LumaError("too-large");
    }
    if (photo.part) releaseCanvas(photo.part.image);
    photo.part = { image: canvas, area, width: photo.width, height: photo.height };
    return true;
  } catch (error) {
    releaseCanvas(canvas);
    throw error;
  } finally {
    bitmap.close();
  }
};

/**
 * Makes the preview of a crop as sharp as it can be at this size. The copy of the whole photo has few pixels in a small
 * crop, so this reads the photo once more and copies only the part that the crop shows, with the same limit of pixels.
 * It does nothing when the copies are good enough already, and `drawPreview` always takes the best one.
 *
 * It resolves to true when there is something sharper to draw. Call it after every change of the crop, without waiting for
 * the call before: the photo is read once at a time, and the part is that of the newest call. Drawing works all the time.
 * It fails with a `LumaError` when the memory is not enough or the file is gone; the preview then stays as it was.
 */
export const sharpenPreview = async (photo: Photo, input: EditState, { maxEdge = Infinity }: Pick<PreviewOptions, "maxEdge"> = {}) => {
  const state = readState(input);
  const area = visibleArea(photo, state);
  const whole = outputSize(photo, state);
  const wanted = Math.min(copyDensity(area), maxEdge / Math.max(whole.width, whole.height));
  // A twentieth more or less is not visible and not worth reading the photo for.
  const lacks = wanted > density(copyFor(photo, area)) * 1.05;
  wishes.set(photo, lacks ? area : undefined);
  if (!lacks) return false;
  const running = readings.get(photo);
  if (running) return running;
  const reading = readPart(photo).finally(() => readings.delete(photo));
  readings.set(photo, reading);
  return reading;
};
