import { LumaError, type LumaErrorCode } from "../error";
import { type EditorMessages, wordsOf } from "./messages";
import { NotLoaded } from "./photos";

/**
 * `not-loaded` is a photo that the caller could not load. `unknown` is everything that is no known failure of the package: a
 * mistake in the editor itself.
 */
export type FailureCode = LumaErrorCode | "not-loaded" | "unknown";

const opening = {
  "not-a-picture": "notAPicture",
  unsupported: "unsupported",
  damaged: "damaged",
  unreadable: "unreadable",
  "too-large": "tooLargeToOpen",
  "cannot-encode": "cannotEncode",
  "invalid-state": "invalidState",
  "font-missing": "fontMissing",
  "not-loaded": "notLoaded",
  unknown: "unknown",
} as const satisfies Record<FailureCode, keyof EditorMessages>;

export const failureOf = (error: unknown): FailureCode => {
  if (error instanceof LumaError) return error.code;
  return error instanceof NotLoaded ? "not-loaded" : "unknown";
};
/** What a person reads when a photo cannot be opened. */
export const openingText = (t: EditorMessages, code: FailureCode): string => t[opening[code]];
/** What a person reads when the picture for a save or an export cannot be made. */
export const savingText = (t: EditorMessages, code: FailureCode, isSave: boolean): string => {
  if (code === "too-large") return t.saveTooLarge;
  return code === "cannot-encode" ? wordsOf(t, isSave).cannotEncode : t[opening[code]];
};
