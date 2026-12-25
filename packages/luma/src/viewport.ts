import type { Size } from "./geometry";
import type { Point } from "./state";

/** Where a picture lies in the area that shows it: its corner in pixels of the area, and how large one of its pixels is. */
export type View = { zoom: number; x: number; y: number };
export type Insets = { top: number; right: number; bottom: number; left: number };

/** The smallest size to zoom out to. A photo that fits its area only when it is smaller still, such as a wide panorama, fits. */
export const minZoom = 0.02;
export const maxZoom = 8;
/** At least this much of the picture stays inside the area, so that a person can always take hold of it. */
const alwaysVisible = 72;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Fits the picture into the area without the parts that something else covers. A small picture is not enlarged. */
export const fitView = (picture: Size, area: Size, insets: Insets): View => {
  const width = Math.max(40, area.width - insets.left - insets.right);
  const height = Math.max(40, area.height - insets.top - insets.bottom);
  const zoom = Math.min(width / picture.width, height / picture.height, 1);
  return { zoom, x: insets.left + (width - picture.width * zoom) / 2, y: insets.top + (height - picture.height * zoom) / 2 };
};

export const clampView = ({ zoom, x, y }: View, picture: Size, area: Size): View => {
  const width = picture.width * zoom;
  const height = picture.height * zoom;
  const keepX = Math.min(alwaysVisible, width);
  const keepY = Math.min(alwaysVisible, height);
  return { zoom, x: clamp(x, keepX - width, area.width - keepX), y: clamp(y, keepY - height, area.height - keepY) };
};

/** Zooms so that the point of the area, such as the pointer, stays over the same place of the picture. */
export const zoomView = (view: View, zoom: number, at: Point): View => {
  const next = clamp(zoom, Math.min(minZoom, view.zoom), maxZoom);
  return { zoom: next, x: at.x - ((at.x - view.x) * next) / view.zoom, y: at.y - ((at.y - view.y) * next) / view.zoom };
};

export const isSameView = (a: View, b: View): boolean =>
  Math.abs(a.zoom - b.zoom) < 0.002 && Math.abs(a.x - b.x) < 1.5 && Math.abs(a.y - b.y) < 1.5;

/**
 * Whether a wheel event comes from a mouse wheel, which zooms, or from a trackpad, which moves the picture. Browsers do
 * not say it. Whole lines, or large even steps without a sideways part, are taken for a wheel.
 */
export const isMouseWheel = ({ deltaMode, deltaX, deltaY }: Pick<WheelEvent, "deltaMode" | "deltaX" | "deltaY">): boolean =>
  deltaMode !== 0 || (deltaX === 0 && Math.abs(deltaY) >= 50 && Number.isInteger(deltaY));
