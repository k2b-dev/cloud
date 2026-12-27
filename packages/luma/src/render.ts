import { LumaError } from "./error";
import { checkFonts, setFont } from "./fonts";
import { type Area, type Matrix, outputSize, pictureMatrix, type Section, type Size, sectionPixels, toPicture } from "./geometry";
import { textLine } from "./layers";
import { traceShape } from "./shapes";
import { type EditState, type Mark, type Redaction, readState, type TextMark } from "./state";
import { toneOf } from "./tone";

/** A photo to draw, with its full size. */
export type Source = Size & {
  /** The photo, or a part of it. It may have fewer pixels than the photo, as the copies for the preview do. */
  image: HTMLCanvasElement | ImageBitmap;
  /** The part of the photo that `image` holds. Without it, `image` holds the whole photo. */
  area?: Area;
};
/** A photo at its place, before colors and marks. */
export type Placed = { image?: Source["image"]; key?: string; pixels?: ImageData };
/** How many pixels of `image` stand for one pixel of the photo. */
export const density = ({ image, area, width, height }: Source): number =>
  Math.max(image.width, image.height) / Math.max(area?.width ?? width, area?.height ?? height);

export type Target = {
  canvas: HTMLCanvasElement;
  /** Long edge in pixels. The picture never gets larger than the pixels that `image` has of the visible part. */
  maxEdge?: number;
  /** Draws only this part of the picture, exactly as it is in the whole one. The canvas gets the size of the part. */
  section?: Section;
  /** Fills what is transparent, for a format without transparency. */
  background?: string;
  /** Keeps the photo at its place for the next drawing on this canvas, because most edits leave the place alone. */
  placed?: Placed;
  /** Whether text may stand in another font until its own is there. */
  isDraft?: boolean;
};

export const releaseCanvas = (canvas: HTMLCanvasElement): void => {
  canvas.width = canvas.height = 0;
};

/**
 * A canvas of this size in the memory of the page, where reading pixels is fast. A browser that has too little memory
 * often hands over a canvas that ignores all drawing, so this draws the last pixel and reads it back.
 */
export const canvasContext = (canvas: HTMLCanvasElement, { width, height }: Size): CanvasRenderingContext2D => {
  // Setting the size also resets whatever the canvas and its context had before.
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new LumaError("too-large");
  context.fillRect(width - 1, height - 1, 1, 1);
  if (context.getImageData(width - 1, height - 1, 1, 1).data[3] !== 255) throw new LumaError("too-large");
  context.clearRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  return context;
};

/** Letters are never drawn larger than this only to make them smaller again. Large ones need it least. */
const largestDrawn = 512;
/**
 * Draws text at the origin. A browser moves small letters to whole pixels, so the words of a small preview would be wider or
 * narrower than those of the saved picture, and both would stand a little beside the place where a person wrote them. Small
 * letters are therefore drawn four times or twice as large. A browser makes them smaller by these numbers without a blur.
 */
const drawText = (context: CanvasRenderingContext2D, { text, color, font }: TextMark, size: number, scale: number) => {
  const { baseline } = textLine(font);
  const write = (context: CanvasRenderingContext2D, size: number, at: number) => {
    setFont(context, size, font);
    context.textBaseline = "alphabetic";
    context.fillStyle = color;
    context.fillText(text, at, at + baseline * size);
  };
  const seen = scale * size;
  const times = [4, 2].find((times) => times * seen <= largestDrawn);
  if (!times) return write(context, size, 0);
  const larger = times * seen;
  setFont(context, larger, font);
  // Some letters reach over their own box.
  const edge = Math.ceil(larger / 2);
  const width = Math.ceil(context.measureText(text).width) + 2 * edge;
  // Longer than some browsers let a canvas be. Exact letters matter less there than words that are seen at all.
  if (width > 8192) return write(context, size, 0);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = 4 * edge;
  const letters = canvas.getContext("2d");
  if (!letters) return write(context, size, 0);
  write(letters, larger, edge);
  const back = size / larger;
  context.drawImage(canvas, -edge * back, -edge * back, canvas.width * back, canvas.height * back);
  canvas.width = canvas.height = 0;
};

const drawMark = (context: CanvasRenderingContext2D, mark: Mark, photo: Size, matrix: Matrix) => {
  context.setTransform(matrix);
  const points = mark.points.map(({ x, y }) => ({ x: x * photo.width, y: y * photo.height }));
  const [first] = points;
  const last = points.at(-1);
  if (!first || !last) return;
  const width = (mark.width * Math.max(photo.width, photo.height)) / 1000;
  context.globalAlpha = mark.tool === "highlighter" ? 0.35 : 1;
  context.lineCap = context.lineJoin = "round";
  context.lineWidth = width;
  // The canvas ignores a color that it does not know and would keep the one of the mark before.
  context.strokeStyle = context.fillStyle = "#000000";
  if (mark.color !== null) context.strokeStyle = mark.color;
  context.beginPath();
  switch (mark.tool) {
    case "text": {
      // Its corner stays at its place in the photo, but the letters are level and never mirrored.
      const scale = Math.hypot(matrix.a, matrix.b);
      const corner = toPicture(matrix, first);
      context.setTransform(scale, 0, 0, scale, corner.x, corner.y);
      drawText(context, mark, width, scale);
      return;
    }
    case "shape":
      traceShape(context, mark, photo);
      if (mark.fill !== null) {
        context.fillStyle = mark.fill;
        context.fill();
      }
      if (mark.color === null) return;
      break;
    case "arrow": {
      const angle = Math.atan2(last.y - first.y, last.x - first.x);
      context.moveTo(first.x, first.y);
      context.lineTo(last.x, last.y);
      for (const side of [-1, 1]) {
        context.moveTo(last.x, last.y);
        context.lineTo(
          last.x - arrowHead * width * Math.cos(angle + (side * Math.PI) / 6),
          last.y - arrowHead * width * Math.sin(angle + (side * Math.PI) / 6),
        );
      }
      break;
    }
    default:
      context.moveTo(first.x, first.y);
      for (const { x, y } of points.slice(1)) context.lineTo(x, y);
      // A single tap has no line, but its round end makes a dot.
      if (points.length === 1) context.lineTo(first.x, first.y);
  }
  context.stroke();
};
/** Length of an arrow's head in line widths. */
const arrowHead = 4;

/**
 * Covers an area so that no pixel shows any of it. A slanted or fractional edge would leave its pixels half covered, and
 * making a photo smaller mixes neighboring pixels. So the cover reaches a thousandth of the picture further, which is the
 * same place in the preview and in the saved file, and at least two pixels of the picture and of the photo.
 */
const cover = (context: CanvasRenderingContext2D, { points: [from, to] }: Redaction, photo: Size, matrix: Matrix, picture: Size) => {
  const pixels = Math.max(2, Math.max(picture.width, picture.height) / 1000);
  const reachX = Math.max(2, pixels / Math.hypot(matrix.a, matrix.b));
  const reachY = Math.max(2, pixels / Math.hypot(matrix.c, matrix.d));
  context.fillRect(
    Math.min(from.x, to.x) * photo.width - reachX,
    Math.min(from.y, to.y) * photo.height - reachY,
    Math.abs(to.x - from.x) * photo.width + 2 * reachX,
    Math.abs(to.y - from.y) * photo.height + 2 * reachY,
  );
};

/** Rows for about two million pixels: a few hundredths of a second. */
const rowsAtOnce = (width: number) => Math.max(1, Math.floor(2_000_000 / width));

/**
 * The one place that turns a photo and a state into a picture, for the preview, for undo and for the saved file. Always in
 * this order: the photo at its place, its colors, marks, redactions, background. Only the size differs, so whatever has a
 * size of its own (grain, vignette, line widths) is measured in shares of the picture or of the photo.
 *
 * It pauses after each part of the work. The preview runs through at once; saving lets the page answer in between. The
 * photo is not needed any more after the first pause.
 */
export function* render(source: Source, input: EditState, target: Target): Generator<void, void> {
  const { canvas, maxEdge = Infinity, section, background, placed } = target;
  const { image, area = { x: 0, y: 0, width: source.width, height: source.height } } = source;
  const state = readState(input);
  if (!target.isDraft) checkFonts(state);
  const whole = outputSize(source, state);
  const size = outputSize(source, state, Math.min(maxEdge, Math.max(1, Math.max(whole.width, whole.height) * density(source))));
  const drawn = section ? sectionPixels(size, section) : { x: 0, y: 0, ...size };
  const { width, height } = drawn;
  const inWhole = pictureMatrix(source, state, size);
  const matrix = { ...inWhole, e: inWhole.e - drawn.x, f: inWhole.f - drawn.y };
  const context = canvasContext(canvas, drawn);

  const { crop, rotation, straighten, flipX, flipY } = state;
  const key = JSON.stringify({ size, drawn, crop, rotation, straighten, flipX, flipY });
  const kept = placed?.image === image && placed.key === key ? placed.pixels : undefined;
  if (!kept) {
    context.setTransform(matrix);
    context.drawImage(image, area.x, area.y, area.width, area.height);
    context.resetTransform();
    if (placed) Object.assign(placed, { image, key, pixels: context.getImageData(0, 0, width, height) });
  }
  yield;

  const tone = toneOf(state, size, drawn);
  if (tone) {
    const most = rowsAtOnce(width);
    for (let top = 0; top < height; top += most) {
      const rows = Math.min(most, height - top);
      const pixels = kept
        ? new ImageData(kept.data.slice(top * width * 4, (top + rows) * width * 4), width)
        : context.getImageData(0, top, width, rows);
      tone(pixels.data, top);
      context.putImageData(pixels, 0, top);
      yield;
    }
  } else if (kept) context.putImageData(kept, 0, 0);

  for (const mark of state.marks) if (!mark.hidden) drawMark(context, mark, source, matrix);
  context.setTransform(matrix);
  context.globalAlpha = 1;
  context.fillStyle = "#000000";
  for (const redaction of state.redactions) cover(context, redaction, source, matrix, size);
  context.resetTransform();

  if (background) {
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = "source-over";
  }
}
