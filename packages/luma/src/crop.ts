import type { Size } from "./geometry";

/** A part of the turned photo: 0 to 1 from its left and top edge. */
export type Crop = { x: number; y: number; width: number; height: number };
/** `original` is the shape of the turned photo. */
export type Aspect = "free" | "original" | { width: number; height: number };
export type Corner = "nw" | "ne" | "sw" | "se";

/** A person cannot make a crop smaller than this share of an edge, and never smaller than one pixel. */
const smallest = 0.02;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Moves a crop back into the photo. */
export const clampCrop = (crop: Crop): Crop => {
  const width = clamp(crop.width, 0, 1);
  const height = clamp(crop.height, 0, 1);
  return { x: clamp(crop.x, 0, 1 - width), y: clamp(crop.y, 0, 1 - height), width, height };
};

/** Width of a crop divided by its height, both as shares of the photo, or nothing for a free crop. */
const shareRatio = (size: Size, aspect: Aspect): number | undefined => {
  if (aspect === "free") return undefined;
  return aspect === "original" ? 1 : ((aspect.width / aspect.height) * size.height) / size.width;
};

/** The largest crop of this shape, in the middle of the photo. `size` is the size of the turned photo. */
export const largestCrop = (size: Size, aspect: Aspect): Crop => {
  const ratio = shareRatio(size, aspect) ?? 1;
  const width = Math.min(1, ratio);
  const height = Math.min(1, 1 / ratio);
  return { x: (1 - width) / 2, y: (1 - height) / 2, width, height };
};

export const moveCrop = (crop: Crop, dx: number, dy: number): Crop => clampCrop({ ...crop, x: crop.x + dx, y: crop.y + dy });

/** Drags one corner by shares of the photo. The opposite corner stays, and so does the shape. */
export const resizeCrop = (crop: Crop, size: Size, aspect: Aspect, corner: Corner, dx: number, dy: number): Crop => {
  const east = corner.endsWith("e");
  const south = corner.startsWith("s");
  // The space from the fixed corner to the edge of the photo.
  const roomX = east ? 1 - crop.x : crop.x + crop.width;
  const roomY = south ? 1 - crop.y : crop.y + crop.height;
  const minX = Math.min(roomX, Math.max(smallest, 1 / size.width));
  const minY = Math.min(roomY, Math.max(smallest, 1 / size.height));
  let width = clamp(crop.width + (east ? dx : -dx), minX, roomX);
  let height = clamp(crop.height + (south ? dy : -dy), minY, roomY);
  const ratio = shareRatio(size, aspect);
  if (ratio !== undefined) {
    // Follow the edge that the person moved further.
    const wanted = Math.abs(width - crop.width) >= Math.abs(height * ratio - crop.width) ? width : height * ratio;
    const most = Math.min(roomX, roomY * ratio);
    width = clamp(wanted, Math.min(most, Math.max(minX, minY * ratio)), most);
    height = width / ratio;
  }
  return { x: east ? crop.x : crop.x + crop.width - width, y: south ? crop.y : crop.y + crop.height - height, width, height };
};
