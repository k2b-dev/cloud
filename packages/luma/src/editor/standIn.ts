import type { Size } from "../geometry";
import type { Photo } from "../photo";
import { createEdits, type Edits } from "./edits";
import type { EditorMessages } from "./messages";
import type { RemotePhoto } from "./photos";

/** While nobody knows the size of a photo, the tools stand beside one of this size. No number of it is shown. */
const anySize: Size = { width: 3000, height: 2000 };

/**
 * What the editor shows for a photo while that one loads: its tools, and its small picture where that one shows the photo
 * as it is. So everything has its place already when the photo arrives.
 */
export type StandIn = {
  edits: Edits;
  thumbnail?: string;
  /** Whether the size of the photo is known, from the caller or because the photo was open before. */
  hasSize: boolean;
  /** Whether the photo was open before. The tools then show what the person did to it, and everything about its file is known. */
  isKept: boolean;
};

/** A photo without its pixels. */
const blank = ({ file, type, width, height }: Pick<Photo, "file" | "type" | "width" | "height">): Photo => {
  const image = document.createElement("canvas");
  image.width = image.height = 1;
  return { file, type, width, height, preview: { image, width, height }, placed: new WeakMap(), close: () => {} };
};

/** Stands in for a photo that was not open yet. Belongs to the owner that calls it. */
export const createStandIn = ({ thumbnail, size }: RemotePhoto, canSave: () => boolean, t: () => EditorMessages): StandIn => {
  const photo = blank({ file: new Blob(), type: "image/jpeg", ...(size ?? anySize) });
  const edits = createEdits(photo, { format: "image/jpeg", name: () => "", canSave, store: () => {}, isExporting: () => false }, t);
  return { edits, thumbnail, hasSize: size !== undefined, isKept: false };
};

/**
 * Stands in for a photo that was open before, with everything that the person did to it. A small picture of the caller
 * does not have these edits, so give one only for a photo without any.
 */
export const keptStandIn = (edits: Edits, thumbnail?: string): StandIn => ({
  edits: { ...edits, photo: blank(edits.photo) },
  thumbnail,
  hasSize: true,
  isKept: true,
});
