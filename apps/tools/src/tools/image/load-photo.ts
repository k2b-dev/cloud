import { ImageIntakeError, type IntakeOptions, type PreparedImage, prepareImage } from "../../image-intake/intake";

export type LoadFailure = "unsupported" | "damaged" | "too-large" | "decoder-unavailable";

export class PhotoLoadError extends Error {
  constructor(public readonly reason: LoadFailure) {
    super(reason);
    this.name = "PhotoLoadError";
  }
}

/** What the editor gets: the file itself, or a picture drawn from it where the editor cannot read the file. */
export type LoadedPhoto = { source: Blob; originalType?: string };

/** Draws a picture that the browser shows and the editor cannot read, such as SVG. */
const draw = async ({ source, width, height }: PreparedImage): Promise<Blob> => {
  const url = URL.createObjectURL(source);
  const canvas = Object.assign(document.createElement("canvas"), { width, height });
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    canvas.getContext("2d")?.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new PhotoLoadError("too-large");
    return blob;
  } finally {
    canvas.width = canvas.height = 0;
    URL.revokeObjectURL(url);
  }
};

/**
 * The intake calls every picture that the browser refuses unreadable. The editor reads the size from the file, so it can
 * tell a picture that is only too large from a broken one.
 */
const isTooLarge = async (file: File, signal: AbortSignal): Promise<boolean> => {
  const { openPhoto, LumaError } = await import("@k2b/luma");
  try {
    (await openPhoto(file, signal)).close();
    return false;
  } catch (error) {
    signal.throwIfAborted();
    return error instanceof LumaError && error.code === "too-large";
  }
};

/**
 * Reads a file as the picture converter does, and then as the editor will. So a file that the editor would refuse says so
 * here, and the photo that is open stays.
 */
export const loadPhoto = async (file: File, options: IntakeOptions): Promise<LoadedPhoto> => {
  const { signal } = options;
  try {
    const prepared = await prepareImage(file, options);
    const { openPhoto, LumaError } = await import("@k2b/luma");
    const check = async (source: Blob) => (await openPhoto(source, signal)).close();
    try {
      await check(prepared.source);
      // Only a decoded HEIC photo is another file than the one that was chosen.
      return { source: prepared.source, originalType: prepared.source === file ? undefined : "image/heic" };
    } catch (error) {
      if (!(error instanceof LumaError)) throw error;
      if (error.code === "too-large") throw new PhotoLoadError("too-large");
      if (error.code !== "not-a-picture" && error.code !== "unsupported") throw new PhotoLoadError("damaged");
      const source = await draw(prepared);
      signal.throwIfAborted();
      await check(source);
      return { source, originalType: file.type || "image/svg+xml" };
    }
  } catch (error) {
    if (!(error instanceof ImageIntakeError)) throw error;
    if (error.reason !== "decode-failed") throw new PhotoLoadError(error.reason);
    throw new PhotoLoadError((await isTooLarge(file, signal)) ? "too-large" : "damaged");
  }
};
