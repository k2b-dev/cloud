import type { Size } from "./geometry";

/** A part of the turned photo: 0 to 1 from its left and top edge. */
export type Crop = { x: number; y: number; width: number; height: number };
/** `original` is the shape of the turned photo. */
export type Aspect = "free" | "original" | { width: number; height: number };
export type Corner = "nw" | "ne" | "sw" | "se";
/** A corner, or the middle of an edge, which changes only one length and therefore needs a free crop. */
export type CropHandle = Corner | "n" | "e" | "s" | "w";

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

/** Drags one corner or edge by shares of the photo. The opposite one stays, and so does the shape. */
export const resizeCrop = (crop: Crop, size: Size, aspect: Aspect, handle: CropHandle, dx: number, dy: number): Crop => {
  const west = handle.endsWith("w");
  const north = handle.startsWith("n");
  // An edge moves in one direction only.
  const across = handle === "n" || handle === "s" ? 0 : west ? -dx : dx;
  const down = handle === "e" || handle === "w" ? 0 : north ? -dy : dy;
  // The space from the fixed corner to the edge of the photo.
  const roomX = west ? crop.x + crop.width : 1 - crop.x;
  const roomY = north ? crop.y + crop.height : 1 - crop.y;
  const minX = Math.min(roomX, Math.max(smallest, 1 / size.width));
  const minY = Math.min(roomY, Math.max(smallest, 1 / size.height));
  let width = clamp(crop.width + across, minX, roomX);
  let height = clamp(crop.height + down, minY, roomY);
  const ratio = shareRatio(size, aspect);
  if (ratio !== undefined) {
    // Follow the edge that the person moved further.
    const wanted = Math.abs(width - crop.width) >= Math.abs(height * ratio - crop.width) ? width : height * ratio;
    const most = Math.min(roomX, roomY * ratio);
    width = clamp(wanted, Math.min(most, Math.max(minX, minY * ratio)), most);
    height = width / ratio;
  }
  return { x: west ? crop.x + crop.width - width : crop.x, y: north ? crop.y + crop.height - height : crop.y, width, height };
};
