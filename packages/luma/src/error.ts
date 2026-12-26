/**
 * Why something did not work. The package has no texts for people; an interface translates these codes.
 *
 * - `not-a-picture`: the file is no picture of a known kind.
 * - `unsupported`: the file is a picture, but this browser does not know its format, such as HEIC in Chromium.
 * - `damaged`: the file is a picture, but a part of it is missing or cannot be read.
 * - `unreadable`: the browser cannot read the file any more, for example because it was moved or changed on disk.
 * - `too-large`: the picture does not fit into the memory or the limits of this browser. `maxEdge` may offer a smaller size.
 * - `cannot-encode`: this browser cannot save the requested format.
 * - `invalid-state`: the editing state is not one that this package wrote.
 * - `font-missing`: a font for text could not be loaded, or nobody loaded it before drawing.
 */
export type LumaErrorCode =
  | "not-a-picture"
  | "unsupported"
  | "damaged"
  | "unreadable"
  | "too-large"
  | "cannot-encode"
  | "invalid-state"
  | "font-missing";

export class LumaError extends Error {
  override readonly name = "LumaError";
  readonly code: LumaErrorCode;
  /** With `too-large` while saving: a long edge to offer as the next try. Nothing is ever made smaller without that choice. */
  readonly maxEdge?: number;
  constructor(code: LumaErrorCode, { maxEdge, cause }: { maxEdge?: number; cause?: unknown } = {}) {
    super(code, { cause });
    this.code = code;
    this.maxEdge = maxEdge;
  }
}
