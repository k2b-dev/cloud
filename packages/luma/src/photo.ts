import { LumaError } from "./error";
import { findPicture } from "./file";
import { type Area, outputSize, type Section, type Size, visibleArea } from "./geometry";
import { canvasContext, density, type Placed, releaseCanvas, render, type Source } from "./render";
import { type EditState, readState } from "./state";

type Copy = Source & { image: HTMLCanvasElement };

/**
 * An opened photo. It holds one small copy for the preview, and after `sharpenPreview` a copy of a crop and one of a
 * section that a person looks at. The full picture is only read again for these and for saving.
 */
export type Photo = Size & {
  file: Blob;
  /** Format of the file according to its content, such as `image/jpeg`. */
  type: string;
  /** The copy of the whole photo for the preview. */
  preview: Copy;
  /** A copy of the part that a crop shows, with more of its pixels. */
  part?: Copy;
  /** A copy around the section that was sharpened last, with the pixels that the screen shows. */
  detail?: Copy;
  /** What each canvas keeps for its next drawing. */
  placed: WeakMap<HTMLCanvasElement, Placed>;
  /** Gives the memory of all copies back. A closed photo can still be saved, and `reopenPhoto` makes it ready to be shown. */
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

/**
 * A section has as many pixels as the screen that shows it, so a large screen needs more than the copy of a photo has.
 * Every browser that is known to limit the size of a canvas allows this many.
 */
export const safePixels = 16_700_000;
const sectionDensity = ({ width, height }: Size) =>
  Math.min(1, Math.sqrt(safePixels / (width * height)), longestCanvas / Math.max(width, height));

const drawCopy = (canvas: HTMLCanvasElement, bitmap: ImageBitmap, area: Area, factor = copyDensity(area)): CanvasRenderingContext2D => {
  const width = Math.max(1, Math.round(area.width * factor));
  const height = Math.max(1, Math.round(area.height * factor));
  const context = canvasContext(canvas, { width, height });
  context.drawImage(bitmap, area.x, area.y, area.width, area.height, 0, 0, width, height);
  return context;
};

let line: Promise<void> | undefined;
/**
 * The one way to work with a full picture. Each piece of work waits until the one before has given its memory back,
 * whichever came first and whichever photo it belongs to: opening, a copy for the preview, a small picture, or a saved
 * file. So no two full pictures are in the memory at once. The first piece starts at once.
 */
export const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const turn = line ? line.then(work) : work();
  const end: Promise<void> = turn.then(
    () => {},
    () => {},
  );
  line = end;
  void end.then(() => {
    if (line === end) line = undefined;
  });
  return turn;
};

/** What a file holds, with the copy for the preview. It fails with a `LumaError`, or with the reason of the signal. */
const readPhoto = async (file: Blob, signal?: AbortSignal): Promise<Pick<Photo, "type" | "width" | "height" | "preview">> => {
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

  return inTurn(async () => {
    signal?.throwIfAborted();
    const bitmap = await decode(file, signal).catch(async (cause: unknown) => {
      throw await refused(cause);
    });
    const image = document.createElement("canvas");
    try {
      const { width, height } = bitmap;
      const context = drawCopy(image, bitmap, { x: 0, y: 0, width, height });
      // WebKit hands over an empty picture for a file that it cannot decode.
      if (isBlank(context, image)) throw await refused();
      return { type: found.type, width, height, preview: { image, width, height } };
    } catch (error) {
      releaseCanvas(image);
      throw error;
    } finally {
      bitmap.close();
    }
  });
};

/** Reads a photo. It fails with a `LumaError`, or with the reason of the signal. */
export const openPhoto = async (file: Blob, signal?: AbortSignal): Promise<Photo> => {
  const photo: Photo = {
    file,
    ...(await readPhoto(file, signal)),
    placed: new WeakMap(),
    close: () => {
      for (const copy of [photo.preview, photo.part, photo.detail]) if (copy) releaseCanvas(copy.image);
      photo.part = photo.detail = undefined;
      photo.placed = new WeakMap();
      wishes.delete(photo);
    },
  };
  return photo;
};

/**
 * Reads a closed photo once more, so that it can be shown again. It stays the same object: whatever belongs to the photo,
 * such as its history or a save on its way, goes on with it. It fails as `openPhoto` does, and the photo then stays closed.
 */
export const reopenPhoto = async (photo: Photo, signal?: AbortSignal): Promise<void> => {
  const { preview } = await readPhoto(photo.file, signal);
  photo.close();
  photo.preview = preview;
};

export type PreviewOptions = {
  /** Long edge in pixels, for example of the place on the screen. */
  maxEdge?: number;
  /** The format that will be saved. For JPEG the preview fills what is transparent, as saving does. */
  format?: string;
  /** Draws only this part of the picture, for a person who looks at it closely. The canvas gets the size of the part. */
  section?: Section;
};

/** JPEG has no transparency; without a background it would turn black. */
export const backgroundFor = (format: string | undefined): string | undefined => (format === "image/jpeg" ? "#ffffff" : undefined);

/** The copy with the most pixels that holds everything a crop or a section shows. */
const copyFor = (photo: Photo, area: Area): Copy => {
  let best = photo.preview;
  for (const copy of [photo.part, photo.detail]) {
    const held = copy?.area;
    const holds =
      held &&
      held.x <= area.x &&
      held.y <= area.y &&
      held.x + held.width >= area.x + area.width &&
      held.y + held.height >= area.y + area.height;
    if (holds && density(copy) > density(best)) best = copy;
  }
  return best;
};

/**
 * The longest edge that a preview of the whole picture can have without being enlarged, once `sharpenPreview` has read the
 * crop. To show more, draw a `section`.
 */
export const previewEdge = (photo: Photo, input: EditState): number => {
  const state = readState(input);
  const { width, height } = outputSize(photo, state);
  return Math.max(width, height) * copyDensity(visibleArea(photo, state));
};

const draw = (photo: Photo, input: EditState, canvas: HTMLCanvasElement, options: PreviewOptions, isDraft: boolean) => {
  const { maxEdge, format, section } = options;
  const state = readState(input);
  const placed = photo.placed.get(canvas) ?? {};
  photo.placed.set(canvas, placed);
  const source = copyFor(photo, visibleArea(photo, state, section));
  for (const _ of render(source, state, { canvas, maxEdge, section, background: backgroundFor(format), placed, isDraft }));
};
/** Draws the picture of a state onto a canvas in one go, and gives the canvas its size. */
export const drawPreview = (photo: Photo, input: EditState, canvas: HTMLCanvasElement, options: PreviewOptions = {}): void =>
  draw(photo, input, canvas, options, false);
/** As `drawPreview`, for the editor: until the font of a text is there, the device writes in a font of its own. */
export const drawDraft = (photo: Photo, input: EditState, canvas: HTMLCanvasElement, options: PreviewOptions = {}): void =>
  draw(photo, input, canvas, options, true);

/** What the preview still lacks, by photo. Only the newest wish for each copy counts, also for a reading on its way. */
type Wish = { area: Area; density: number };
const wishes = new WeakMap<Photo, { part?: Wish; detail?: Wish }>();
const readings = new WeakMap<Photo, Promise<boolean>>();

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

/**
 * Draws the middle of a photo as a small square, without opening the photo. The canvas gets the length of the `edge`. The
 * full picture is read beside the page and is gone afterwards. It fails with a `LumaError`, or with the reason of the signal.
 */
export const drawThumbnail = (file: Blob, canvas: HTMLCanvasElement, edge: number, signal?: AbortSignal): Promise<void> =>
  inTurn(async () => {
    signal?.throwIfAborted();
    const bitmap = await decodeAside(file).catch(async (cause: unknown) => {
      throw new LumaError((await canRead(file)) ? "damaged" : "unreadable", { cause });
    });
    try {
      const { width, height } = bitmap;
      const side = Math.min(width, height);
      const middle = { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side };
      drawCopy(canvas, bitmap, middle, edge / side);
    } finally {
      bitmap.close();
    }
  });

/** Copies one part of the full picture. */
const copyPart = (photo: Photo, bitmap: ImageBitmap, { area, density: factor }: Wish): Copy => {
  const canvas = document.createElement("canvas");
  try {
    const context = drawCopy(canvas, bitmap, area, factor);
    if (isBlank(context, canvas)) {
      // Either this part is transparent, or the browser had too little memory and handed over an empty picture.
      const { image } = photo.preview;
      const factor = density(photo.preview);
      const [x, y] = [Math.floor(area.x * factor), Math.floor(area.y * factor)];
      const size = { width: Math.ceil(area.width * factor), height: Math.ceil(area.height * factor) };
      const shown = image.getContext("2d")?.getImageData(x, y, size.width, size.height);
      if (shown && hasPixels(shown)) throw new LumaError("too-large");
    }
    return { image: canvas, area, width: photo.width, height: photo.height };
  } catch (error) {
    releaseCanvas(canvas);
    throw error;
  }
};

/** Reads the photo once for every copy that is wished for by then. */
const readParts = async (photo: Photo): Promise<boolean> => {
  const wished = () => {
    const { part, detail } = wishes.get(photo) ?? {};
    // The person went back to a wider crop or closed the photo in the meantime.
    return photo.preview.image.width > 0 && (part || detail) ? { part, detail } : undefined;
  };
  try {
    if (!wished()) return false;
    const bitmap = await decodeAside(photo.file).catch(async (cause: unknown) => {
      throw new LumaError((await canRead(photo.file)) ? "too-large" : "unreadable", { cause });
    });
    try {
      const wish = wished();
      for (const kind of ["part", "detail"] as const) {
        const wanted = wish?.[kind];
        if (!wanted) continue;
        const copy = copyPart(photo, bitmap, wanted);
        const old = photo[kind];
        photo[kind] = copy;
        wishes.set(photo, { ...wishes.get(photo), [kind]: undefined });
        if (old) releaseCanvas(old.image);
      }
      return wish !== undefined;
    } finally {
      bitmap.close();
    }
  } finally {
    // Not a moment later: the next wish needs a reading of its own.
    readings.delete(photo);
  }
};

/** The area with as much around it as a copy may have pixels, so that a person can move the picture a little. */
const withSurroundings = (area: Area, photo: Size, factor: number): Area => {
  const grow = Math.max(1, Math.sqrt(previewPixels / (area.width * area.height)) / factor);
  const side = (from: number, length: number, whole: number) => {
    const longer = Math.min(whole, Math.round(length * grow));
    return { from: Math.max(0, Math.min(whole - longer, Math.floor(from - (longer - length) / 2))), length: longer };
  };
  const across = side(area.x, area.width, photo.width);
  const down = side(area.y, area.height, photo.height);
  return { x: across.from, y: down.from, width: across.length, height: down.length };
};

/**
 * Makes the preview of a crop as sharp as it can be at this size. The copy of the whole photo has few pixels in a small
 * crop, so this reads the photo once more and copies only the part that the crop shows, with the same limit of pixels.
 * With a `section`, it does the same for what a person looks at closely, with every pixel that the screen shows. It does
 * nothing when the copies are good enough already, and `drawPreview` always takes the best one.
 *
 * It resolves to true when there is something sharper to draw. Call it after every change of the crop or the section,
 * without waiting for the call before: the photo is read once at a time, and the copies are those of the newest calls.
 * Drawing works all the time. It fails with a `LumaError` when the memory is not enough or the file is gone; the preview
 * then stays as it was.
 */
export const sharpenPreview = async (
  photo: Photo,
  input: EditState,
  { maxEdge = Infinity, section }: Pick<PreviewOptions, "maxEdge" | "section"> = {},
) => {
  const state = readState(input);
  const area = visibleArea(photo, state, section);
  const whole = outputSize(photo, state);
  const wanted = Math.min(section ? sectionDensity(area) : copyDensity(area), maxEdge / Math.max(whole.width, whole.height));
  // A twentieth more or less is not visible and not worth reading the photo for.
  const lacks = wanted > density(copyFor(photo, area)) * 1.05;
  const wish = section ? { area: withSurroundings(area, photo, wanted), density: wanted } : { area, density: copyDensity(area) };
  wishes.set(photo, { ...wishes.get(photo), [section ? "detail" : "part"]: lacks ? wish : undefined });
  if (!lacks) return false;
  const running = readings.get(photo);
  if (running) return running;
  const reading = inTurn(() => readParts(photo));
  readings.set(photo, reading);
  return reading;
};
