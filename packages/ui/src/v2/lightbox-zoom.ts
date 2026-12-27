import type { PagePlace } from "./lightbox-pdf-place";

/** Where a person left a file: coming back to it shows the same zoom, turn and place. */
export type ReadingPlace = {
  zoom?: number;
  angle: number;
  /** The scroll position of a picture. */
  left?: number;
  top?: number;
  /** The place in a PDF. */
  at?: PagePlace;
  sidebar?: boolean;
  /** The zoom of the opening fit. While the file still has it, it follows the size of the view. */
  start?: number;
};

/** `start` is the fit a file opens with; it never enlarges the file. */
export type FitMode = "start" | "page" | "width";

/** A place on the screen, in client pixels. */
export type LightboxPoint = { x: number; y: number };

export const MIN_ZOOM = 0.025;
export const MAX_ZOOM = 5;
/** One press of plus or minus. */
export const ZOOM_STEP = 1.2;
/** The scale menu, in percent of the file's own size. */
export const ZOOM_CHOICES = [50, 75, 100, 125, 150, 200, 300] as const;

export const clampZoom = (value: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));

/** The person chose no zoom yet: the file still has the one it opened with. */
export const followsStart = (place: ReadingPlace, zoom: number) => place.start !== undefined && Math.abs(place.start - zoom) < 1e-6;
