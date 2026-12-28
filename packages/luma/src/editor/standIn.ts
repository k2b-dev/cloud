import type { Size } from "../geometry";
import type { Photo } from "../photo";
import { createEdits, type Edits } from "./edits";
import type { RemotePhoto } from "./photos";

/** While nobody knows the size of a photo, the tools stand beside one of this size. No number of it is shown. */
const anySize: Size = { width: 3000, height: 2000 };

/**
 * What the editor shows for a photo while that one loads: the tools as they are for a photo without edits, and its small
 * picture. So everything has its place already when the photo arrives.
 */
export type StandIn = {
  edits: Edits;
  thumbnail?: string;
  /** The size of the photo, if the caller knows it. */
  size?: Size;
};

/** Belongs to the owner that calls it. */
export const createStandIn = ({ thumbnail, size }: RemotePhoto): StandIn => {
  const image = document.createElement("canvas");
  image.width = image.height = 1;
  const { width, height } = size ?? anySize;
  const photo: Photo = {
    file: new Blob(),
    type: "image/jpeg",
    width,
    height,
    preview: { image, width, height },
    placed: new WeakMap(),
    close: () => {},
  };
  return { edits: createEdits(photo, { format: "image/jpeg", onSave: () => {}, isExporting: () => false }), thumbnail, size };
};
