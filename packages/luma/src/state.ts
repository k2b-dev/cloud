import { type Aspect, type Crop, clampCrop } from "./crop";
import { LumaError } from "./error";

/** A place in the photo as the camera meant it: 0 to 1 from its left and top edge, before any crop or rotation. */
export type Point = { x: number; y: number };
export type Rotation = 0 | 90 | 180 | 270;

export type Adjustments = {
  /** 0 to 2, where 1 changes nothing. */
  brightness: number;
  /** 0 to 2, where 1 changes nothing. */
  contrast: number;
  /** 0 to 2, where 1 changes nothing. */
  saturation: number;
  /** -1 (cold) to 1 (warm), where 0 changes nothing. */
  warmth: number;
  /** 0 to 1. */
  vignette: number;
  /** 0 to 1. */
  grain: number;
};

export const lookNames = ["original", "vivid", "soft", "mono", "warm", "cool", "mono-hard", "faded", "vintage"] as const;
export type Look = (typeof lookNames)[number];

export const drawingTools = ["pen", "highlighter", "arrow"] as const;
export const shapeNames = ["rectangle", "ellipse", "triangle", "star", "heart"] as const;
export type Shape = (typeof shapeNames)[number];
/** The fonts for text. Their files come with the package. */
export const textFonts = ["plain", "serif", "mono", "handwriting", "marker", "headline"] as const;
export type TextFont = (typeof textFonts)[number];
type MarkBase = {
  /** Unique among marks and redactions of one state. */
  id: number;
  points: readonly Point[];
  /** Width of the line, or height of the text, in thousandths of the photo's long edge. */
  width: number;
  /** A hidden mark is neither drawn nor saved. */
  hidden?: boolean;
};
/** `pen` and `highlighter` follow all points; an arrow goes from the first to the last. */
export type DrawnMark = MarkBase & { tool: (typeof drawingTools)[number]; color: string };
/** The colors of a shape. `null` is none. One of the two is always there, because nobody would see the shape otherwise. */
export type ShapeColors = {
  /** Color of the line. */
  color: string | null;
  /** Color of the area inside. */
  fill: string | null;
};
/** A shape fills the box between its first and its last point, whichever corners these are. */
export type ShapeMark = MarkBase &
  ShapeColors & {
    tool: "shape";
    shape: Shape;
    /** Where its top points to in the photo, in degrees clockwise: a star that was drawn on a turned photo is upright there. */
    top: Rotation;
  };
/** Text hangs from its first point, its top left corner in the picture. It is level and never mirrored, however the photo lies. */
export type TextMark = MarkBase & { tool: "text"; text: string; color: string; font: TextFont };
export type Mark = DrawnMark | ShapeMark | TextMark;

/**
 * An area that nobody may see. It is not a mark: it has no color, no opacity and nothing that hides it, and it is kept
 * apart from the marks, so no state can put a mark above it.
 */
export type Redaction = { id: number; tool: "redact"; points: readonly [Point, Point] };

/**
 * Everything a person changed, as plain data that survives JSON. The order in which it takes effect is fixed and does
 * not depend on the order of the edits: see `render`.
 */
export type EditState = {
  /** The visible part of the turned photo. */
  crop: Crop;
  /** The shape that the crop keeps while a person changes it. */
  aspect: Aspect;
  rotation: Rotation;
  /** -45 to 45 degrees, clockwise. */
  straighten: number;
  /** Mirrors the turned photo, not the original. */
  flipX: boolean;
  flipY: boolean;
  adjustments: Adjustments;
  look: Look;
  /** 0 to 1. */
  lookStrength: number;
  /** In drawing order; the last one is on top. */
  marks: readonly Mark[];
  redactions: readonly Redaction[];
};

export const neutralAdjustments: Adjustments = { brightness: 1, contrast: 1, saturation: 1, warmth: 0, vignette: 0, grain: 0 };

export const initialState = (): EditState => ({
  crop: { x: 0, y: 0, width: 1, height: 1 },
  aspect: "free",
  rotation: 0,
  straighten: 0,
  flipX: false,
  flipY: false,
  adjustments: neutralAdjustments,
  look: "original",
  lookStrength: 1,
  marks: [],
  redactions: [],
});

const invalid = (): never => {
  throw new LumaError("invalid-state");
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : invalid());
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : invalid());
const number = (value: unknown, min = -Infinity, max = Infinity): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : invalid();
const boolean = (value: unknown): boolean => (typeof value === "boolean" ? value : invalid());
const string = (value: unknown): string => (typeof value === "string" ? value : invalid());
const oneOf = <T>(value: unknown, options: readonly T[]): T => options.find((option) => option === value) ?? invalid();

const readPoint = (value: unknown): Point => {
  const { x, y } = record(value);
  return { x: number(x), y: number(y) };
};
const readAspect = (value: unknown): Aspect => {
  if (value === "free" || value === "original") return value;
  const { width, height } = record(value);
  return number(width) > 0 && number(height) > 0 ? { width: number(width), height: number(height) } : invalid();
};
const readCrop = (value: unknown): Crop => {
  const { x, y, width, height } = record(value);
  if (number(width) <= 0 || number(height) <= 0) invalid();
  return clampCrop({ x: number(x), y: number(y), width: number(width), height: number(height) });
};
const rotations: readonly Rotation[] = [0, 90, 180, 270];
const readMark = (value: unknown): Mark => {
  const { id, tool, points, color, fill, width, hidden, text, font, shape, top } = record(value);
  const base = {
    id: number(id),
    points: list(points).map(readPoint),
    width: number(width, 0),
    ...(hidden === undefined || !boolean(hidden) ? {} : { hidden: true }),
  };
  if (base.points.length === 0) invalid();
  if (tool === "text") return { ...base, tool, text: string(text), color: string(color), font: oneOf(font, textFonts) };
  if (tool !== "shape") return { ...base, tool: oneOf(tool, drawingTools), color: string(color) };
  if (color === null && fill === null) invalid();
  return {
    ...base,
    tool,
    shape: oneOf(shape, shapeNames),
    top: oneOf(top, rotations),
    color: color === null ? null : string(color),
    fill: fill === null ? null : string(fill),
  };
};
const readRedaction = (value: unknown): Redaction => {
  const { id, points } = record(value);
  // Further out than one photo length makes no difference, but a very large number could keep the area from being drawn.
  const [from, to, ...more] = list(points)
    .map(readPoint)
    .map(({ x, y }) => ({ x: number(x, -1, 2), y: number(y, -1, 2) }));
  return from && to && more.length === 0 ? { id: number(id), tool: "redact", points: [from, to] } : invalid();
};

/**
 * Reads a state from plain data, such as parsed JSON. It keeps only what a state has, moves numbers into their range and
 * throws `invalid-state` for anything else. Drawing reads every state this way, so a broken number can never drop a redaction.
 */
export const readState = (value: unknown): EditState => {
  const state = record(value);
  const adjustments = record(state.adjustments);
  return {
    crop: readCrop(state.crop),
    aspect: readAspect(state.aspect),
    rotation: oneOf(state.rotation, rotations),
    straighten: number(state.straighten, -45, 45),
    flipX: boolean(state.flipX),
    flipY: boolean(state.flipY),
    adjustments: {
      brightness: number(adjustments.brightness, 0, 2),
      contrast: number(adjustments.contrast, 0, 2),
      saturation: number(adjustments.saturation, 0, 2),
      warmth: number(adjustments.warmth, -1, 1),
      vignette: number(adjustments.vignette, 0, 1),
      grain: number(adjustments.grain, 0, 1),
    },
    look: oneOf(state.look, lookNames),
    lookStrength: number(state.lookStrength, 0, 1),
    marks: list(state.marks).map(readMark),
    redactions: list(state.redactions).map(readRedaction),
  };
};
