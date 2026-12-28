import type { Size } from "../geometry";

/** A photo that the caller has. The editor tells such photos apart by their `source`. */
export type LoadedPhoto = {
  source: Blob;
  /** Name of the photo, to be shown. */
  name?: string;
  /**
   * The media type of the chosen file, where `source` is a picture that the caller made from it, such as a decoded HEIC
   * photo. The editor then offers and names formats as it does for the file itself.
   */
  originalType?: string;
  id?: undefined;
};

/** A photo that the editor loads when a person opens it. */
export type RemotePhoto = {
  /**
   * What the editor tells the photo apart by, such as its path. The same photo keeps it whenever the caller makes the list
   * anew, and no other photo has it.
   */
  id: string;
  /**
   * Loads the complete file. The signal ends as soon as nobody waits for it any more. The media type of the chosen file comes
   * along where the caller had to convert it, as in `LoadedPhoto`.
   */
  load: (options: { signal: AbortSignal }) => Promise<Blob | Pick<LoadedPhoto, "source" | "originalType">>;
  /** Name of the photo, to be shown. */
  name?: string;
  /** Address of a small picture. It stands in the strip, and in the place of the photo while that one loads. */
  thumbnail?: string;
  /**
   * Pixels of the photo as a person sees it, so after the turn that a camera noted. With them, the small picture has the size
   * and the place of the complete one from the start.
   */
  size?: Size;
  source?: undefined;
};

export type EditorPhoto = LoadedPhoto | RemotePhoto;

/** What the editor tells photos apart by: the `id` of a photo that it loads, or the `source` of one that is there. */
export type PhotoKey = string | Blob;
export const keyOf = (photo: EditorPhoto): PhotoKey => photo.source ?? photo.id;

/** The file of a photo did not arrive. */
export class NotLoaded extends Error {}

/** The file of a photo, loaded if it is not there yet. It fails with `NotLoaded`, or with the reason of the signal. */
export const fileOf = async (photo: EditorPhoto, signal: AbortSignal): Promise<Pick<LoadedPhoto, "source" | "originalType">> => {
  if (photo.source) return photo;
  try {
    const loaded = await photo.load({ signal });
    return loaded instanceof Blob ? { source: loaded } : loaded;
  } catch (cause) {
    signal.throwIfAborted();
    throw new NotLoaded("The caller could not load the photo", { cause });
  }
};
